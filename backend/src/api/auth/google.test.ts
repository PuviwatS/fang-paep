import crypto from "node:crypto";
import path from "node:path";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "../../../scripts/migrate";
import { hasTestDatabase, resetTestDatabase, testDatabaseUrl, testPool } from "../../test-db";
import type { Express } from "express";

describe.skipIf(!hasTestDatabase())("Google OAuth", () => {
  const pool = testPool();
  const clientId = "fixture.apps.googleusercontent.com";
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const origin = "http://localhost:3000";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "fixture-key" };
  let app: Express;
  let database: typeof import("../../config/db").db;
  let currentNonce = "";
  let codeChallenge = "";
  let subject = "google-user";
  let email = "google-user@gmail.com";
  let audience = clientId;
  let verified = true;
  let nonceMismatch = false;
  const fakeFetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] });
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const form = options?.body as URLSearchParams;
    expect(form.get("redirect_uri")).toBe(`${origin}/api/auth/google/callback`);
    expect(
      crypto
        .createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url"),
    ).toBe(codeChallenge);
    const token = jwt.sign(
      {
        email,
        email_verified: verified,
        nonce: nonceMismatch ? "wrong" : currentNonce,
        name: "Google Player",
      },
      privateKey,
      {
        algorithm: "RS256",
        keyid: "fixture-key",
        subject,
        audience,
        issuer: "https://accounts.google.com",
        expiresIn: "5m",
      },
    );
    return Response.json({ id_token: token });
  });

  beforeAll(async () => {
    for (const [key, value] of Object.entries({
      DATABASE_URL: testDatabaseUrl(),
      FRONTEND_URL: origin,
      JWT_SECRET: "google-test-access-secret-1234567890123456",
      JWT_REFRESH_SECRET: "google-test-refresh-secret-1234567890123456",
      GOOGLE_CLIENT_ID: clientId,
      GOOGLE_CLIENT_SECRET: "fixture-secret",
    }))
      vi.stubEnv(key, value);
    await resetTestDatabase(pool);
    await migrate(pool, path.resolve(process.cwd(), "migrations"));
    const { createApp } = await import("../../app");
    database = (await import("../../config/db")).db;
    app = createApp({ mailer: { send: async () => {} } });
    vi.stubGlobal("fetch", fakeFetch);
  });

  afterAll(async () => {
    await database?.end();
    await pool.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function begin(next = "/account") {
    const result = await request(app).get("/api/auth/google").query({ next }).expect(302);
    const authorize = new URL(result.headers.location);
    expect(authorize.origin).toBe("https://accounts.google.com");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    currentNonce = authorize.searchParams.get("nonce")!;
    codeChallenge = authorize.searchParams.get("code_challenge")!;
    const cookie = (result.headers["set-cookie"] as unknown as string[]).find((value) =>
      value.startsWith("fp_google="),
    )!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    return { state: authorize.searchParams.get("state")!, cookie: cookie.split(";", 1)[0] };
  }

  function callback(attempt: { state: string; cookie: string }) {
    return request(app)
      .get("/api/auth/google/callback")
      .query({ state: attempt.state, code: "fixture-code" })
      .set("Cookie", attempt.cookie);
  }

  it("rejects invalid state, consumes valid state once, verifies a signed ID token and creates the app session", async () => {
    const attempt = await begin("/lava");
    await callback({ ...attempt, cookie: "fp_google=bad" })
      .expect(302)
      .expect("Location", `${origin}/login?error=google`);
    expect(fakeFetch).not.toHaveBeenCalled();
    const response = await callback(attempt).expect(302).expect("Location", `${origin}/lava`);
    const session = (response.headers["set-cookie"] as unknown as string[]).find((value) =>
      value.startsWith("fp_access="),
    )!;
    await request(app)
      .get("/api/auth/me")
      .set("Cookie", session.split(";", 1)[0])
      .expect(200)
      .expect((res: request.Response) => expect(res.body.user.email).toBe(email));
    await callback(attempt).expect(302).expect("Location", `${origin}/login?error=google`);
    const { rows } = await pool.query(
      "SELECT u.password_hash,u.google_subject,p.display_name FROM users u JOIN profiles p ON p.id=u.id WHERE u.email=$1",
      [email],
    );
    expect(rows).toEqual([{ password_hash: null, google_subject: subject, display_name: "Google Player" }]);
    await request(app).post("/api/auth/signin").send({ email, password: "something" }).expect(401);
    await callback(await begin("//malicious.example"))
      .expect(302)
      .expect("Location", `${origin}/account`);
    expect((await pool.query("SELECT count(*) FROM users WHERE email=$1", [email])).rows[0].count).toBe("1");
  });

  it("rejects bad audience, wrong nonce and unverified email", async () => {
    audience = "wrong";
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google`);
    audience = clientId;
    nonceMismatch = true;
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google`);
    nonceMismatch = false;
    verified = false;
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google`);
    verified = true;
  });

  it("does not let Google claims link to unverified or third-party existing email accounts", async () => {
    subject = "unverified-collision";
    email = "unverified@gmail.com";
    await pool.query(
      "INSERT INTO users(id,email,password_hash,email_verified) VALUES($1,$2,'placeholder',false)",
      [crypto.randomUUID(), email],
    );
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google_conflict`);
    email = "third-party@example.com";
    await pool.query(
      "INSERT INTO users(id,email,password_hash,email_verified) VALUES($1,$2,'placeholder',true)",
      [crypto.randomUUID(), email],
    );
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google_email`);
    expect(
      (await pool.query("SELECT google_subject FROM users WHERE email=$1", [email])).rows[0].google_subject,
    ).toBeNull();
    email = "unused-third-party@example.com";
    await callback(await begin())
      .expect(302)
      .expect("Location", `${origin}/login?error=google_email`);
    expect((await pool.query("SELECT count(*) FROM users WHERE email=$1", [email])).rows[0].count).toBe("0");
  });
});
