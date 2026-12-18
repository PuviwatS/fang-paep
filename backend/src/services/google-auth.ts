import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config";
import { db, type Queryable } from "../config/db";
import { AppError } from "../middleware/error";

const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
export const googleEnabled = Boolean(googleClientId && googleClientSecret);
const redirectUri = `${config.frontendUrl}/api/auth/google/callback`;

const random = () => crypto.randomBytes(32).toString("base64url");
const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const invalid = () => new AppError("GOOGLE_AUTH_INVALID", "Invalid Google sign-in", 401);

function requireGoogle() {
  if (!googleEnabled) throw new AppError("GOOGLE_AUTH_UNAVAILABLE", "Google sign-in is unavailable", 503);
}

export function googleNextPath(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    [...value].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)
  )
    return "/account";
  try {
    const target = new URL(value, config.frontendUrl);
    if (target.pathname.startsWith("//") || /%(?:2f|5c|25)/i.test(target.pathname)) return "/account";
    return target.origin === config.frontendUrl ? target.pathname + target.search + target.hash : "/account";
  } catch {
    return "/account";
  }
}

export async function beginGoogleLogin(next: unknown) {
  requireGoogle();
  const state = random();
  const browser = random();
  const verifier = random();
  const nonce = random();
  await db.query("DELETE FROM private.google_oauth_attempts WHERE expires_at <= now()");
  await db.query(
    `INSERT INTO private.google_oauth_attempts (state_hash,browser_hash,code_verifier,nonce,next_path)
     VALUES ($1,$2,$3,$4,$5)`,
    [hash(state), hash(browser), verifier, nonce, googleNextPath(next)],
  );
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: googleClientId!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), browser };
}

const claimsSchema = z.object({
  sub: z.string().min(1).max(255),
  email: z
    .string()
    .email()
    .max(320)
    .transform((value) => value.toLowerCase()),
  email_verified: z.literal(true),
  nonce: z.string(),
  exp: z.number().int(),
  iat: z.number().int(),
  name: z.string().optional(),
  hd: z.string().min(1).optional(),
  azp: z.string().optional(),
});

export type GoogleIdentity = z.infer<typeof claimsSchema>;

export async function verifyGoogleToken(token: string, expectedNonce: string): Promise<GoogleIdentity> {
  requireGoogle();
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || decoded.header.alg !== "RS256" || !decoded.header.kid) throw invalid();
  const response = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw invalid();
  const keys = z
    .object({
      keys: z.array(
        z.object({ kty: z.literal("RSA"), kid: z.string(), n: z.string(), e: z.string() }).passthrough(),
      ),
    })
    .parse(await response.json()).keys;
  const key = keys.find((item) => item.kid === decoded.header.kid);
  if (!key) throw invalid();
  const claims = claimsSchema.parse(
    jwt.verify(token, crypto.createPublicKey({ key, format: "jwk" }), {
      algorithms: ["RS256"],
      audience: googleClientId!,
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      maxAge: "10m",
      clockTolerance: 5,
    }),
  );
  if (
    claims.nonce !== expectedNonce ||
    claims.iat > Math.floor(Date.now() / 1000) + 5 ||
    (claims.azp !== undefined && claims.azp !== googleClientId)
  )
    throw invalid();
  return claims;
}

export async function finishGoogleLogin(state: unknown, browser: unknown, code: unknown) {
  requireGoogle();
  if (
    typeof state !== "string" ||
    typeof browser !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    !/^[A-Za-z0-9_-]{43}$/.test(browser)
  )
    throw invalid();
  const {
    rows: [attempt],
  } = await db.query<{ code_verifier: string; nonce: string; next_path: string }>(
    `DELETE FROM private.google_oauth_attempts WHERE state_hash=$1 AND browser_hash=$2 AND expires_at > now()
     RETURNING code_verifier,nonce,next_path`,
    [hash(state), hash(browser)],
  );
  if (!attempt || typeof code !== "string" || !code || code.length > 2048) throw invalid();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: googleClientId!,
      client_secret: googleClientSecret!,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: attempt.code_verifier,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw invalid();
  const { id_token } = z.object({ id_token: z.string().min(1) }).parse(await response.json());
  return {
    identity: await verifyGoogleToken(id_token, attempt.nonce),
    next: googleNextPath(attempt.next_path),
  };
}

type User = { id: string; email: string; google_subject: string | null; email_verified: boolean };
export async function googleUser(client: Queryable, identity: GoogleIdentity) {
  // Serialize callbacks for the same Google subject and email. Always use the stored subject for returning users.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`google-sub:${identity.sub}`]);
  const bySubject = await client.query<User>(
    "SELECT id,email,google_subject,email_verified FROM users WHERE google_subject=$1 FOR UPDATE",
    [identity.sub],
  );
  if (bySubject.rows[0]) return bySubject.rows[0];
  if (!identity.email.endsWith("@gmail.com") && !identity.hd)
    throw new AppError("GOOGLE_EMAIL_NOT_AUTHORITATIVE", "Use email sign-in for this address", 403);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `google-email:${identity.email}`,
  ]);
  const {
    rows: [existing],
  } = await client.query<User>(
    "SELECT id,email,google_subject,email_verified FROM users WHERE email=$1 FOR UPDATE",
    [identity.email],
  );
  if (existing) {
    // Google is authoritative for Gmail and Google Workspace addresses. Never merge with an unverified or separately linked account.
    if (!existing.email_verified || existing.google_subject) {
      throw new AppError("GOOGLE_ACCOUNT_CONFLICT", "Use your existing sign-in method", 409);
    }
    await client.query("UPDATE users SET google_subject=$1 WHERE id=$2", [identity.sub, existing.id]);
    return existing;
  }
  const id = crypto.randomUUID();
  // OAuth-only accounts cannot authenticate by password until a verified email reset sets a password.
  const {
    rows: [user],
  } = await client.query<User>(
    "INSERT INTO users(id,email,password_hash,email_verified,google_subject) VALUES($1,$2,NULL,true,$3) RETURNING id,email,google_subject,email_verified",
    [id, identity.email, identity.sub],
  );
  const name = [...(identity.name?.trim() || identity.email.split("@")[0])].slice(0, 40).join("");
  await client.query("INSERT INTO profiles(id,display_name) VALUES($1,$2)", [id, name]);
  return user;
}
