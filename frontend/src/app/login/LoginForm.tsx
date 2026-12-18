"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/providers/AuthProvider";
import ui from "@/components/ui/Page.module.css";
import { authErrorMessage } from "@/lib/auth-errors";
import { api, ApiRequestError } from "@/lib/api/client";
import { safeNextPath } from "@/lib/safe-next";

type Mode = "login" | "register";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const { ready, user, refreshUser } = useAuth();

  const [mode, setMode] = useState<Mode>(params.get("mode") === "register" ? "register" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    params.get("error") === "link"
      ? "ลิงก์ยืนยันหมดอายุหรือใช้ไปแล้ว ลองเข้าสู่ระบบอีกครั้ง"
      : params.get("error") === "google_conflict"
        ? "อีเมลนี้มีบัญชีแล้ว กรุณาเข้าสู่ระบบด้วยวิธีเดิม"
        : params.get("error") === "google_email"
          ? "อีเมลนี้ต้องยืนยันผ่านอีเมล กรุณาสมัครหรือเข้าสู่ระบบด้วยอีเมล"
          : params.get("error") === "google_unavailable"
            ? "Google Login ยังไม่เปิดให้บริการ"
            : params.get("error") === "google"
              ? "เข้าสู่ระบบด้วย Google ไม่สำเร็จ กรุณาลองใหม่"
              : null,
  );
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<{ enabled: boolean }>("/api/auth/google/status")
      .then((result) => {
        if (active) setGoogleEnabled(result.enabled);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function resendVerification() {
    if (!sentTo) return;
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/auth/resend-verification", { email: sentTo });
    } catch (requestError) {
      setError(authErrorMessage(requestError instanceof ApiRequestError ? requestError : { message: "" }));
    } finally {
      setBusy(false);
    }
  }

  // Already logged in: go where the player was heading.
  useEffect(() => {
    if (ready && user) router.replace(next);
  }, [ready, user, next, router]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === "register" && password.length < 8) {
      return setError("รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร");
    }
    if (mode === "register" && new TextEncoder().encode(password).length > 72) {
      return setError("รหัสผ่านยาวเกิน 72 ไบต์");
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        await api.post("/api/auth/signin", { email, password });
        await refreshUser();
        router.replace(next);
        router.refresh();
      } else {
        await api.post("/api/auth/signup", { email, password, displayName: displayName.trim() || undefined });
        setSentTo(email);
      }
    } catch (requestError) {
      const error = requestError instanceof ApiRequestError ? requestError : { code: "", message: "" };
      if (
        (mode === "login" && error.code === "EMAIL_NOT_VERIFIED") ||
        (mode === "register" && (error.code === "EMAIL_DELIVERY_FAILED" || error.code === "EMAIL_IN_USE"))
      ) {
        setSentTo(email);
        setError(authErrorMessage(error));
      } else setError(authErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <div className={ui.page}>
        <h1 className={ui.title}>เช็คอีเมลของคุณ</h1>
        <div className={ui.card}>
          <p className={ui.muted}>
            ส่งลิงก์ยืนยันไปที่ <strong>{sentTo}</strong> แล้ว กดลิงก์ในอีเมลเพื่อเปิดใช้บัญชี
            (ถ้าไม่เห็นให้ดูในโฟลเดอร์สแปม)
          </p>
          <button type="button" className={ui.ghostButton} onClick={() => setSentTo(null)}>
            กลับ
          </button>
          <button type="button" className={ui.ghostButton} disabled={busy} onClick={resendVerification}>
            {busy ? "กำลังส่ง…" : "ส่งลิงก์อีกครั้ง"}
          </button>
          {error && <p className={ui.error}>{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className={ui.page}>
      <h1 className={ui.title}>{mode === "login" ? "เข้าสู่ระบบ" : "สมัครสมาชิก"}</h1>
      <p className={ui.lead}>เก็บสถิติข้ามเครื่อง ติดอันดับรายวัน และสมัครพลัสได้</p>

      <button
        className={ui.ghostButton}
        type="button"
        disabled={busy || !googleEnabled}
        onClick={() =>
          window.location.assign(
            `/api/auth/google?next=${encodeURIComponent(params.get("next") ? next : "/account")}`,
          )
        }
      >
        เข้าสู่ระบบด้วย Google
      </button>
      {!googleEnabled && <p className={ui.muted}>Google Login ยังไม่เปิดให้บริการ</p>}

      <div className={ui.tabs} role="tablist">
        {(["login", "register"] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mode === key}
            className={mode === key ? `${ui.tab} ${ui.tabActive}` : ui.tab}
            onClick={() => {
              setMode(key);
              setError(null);
            }}
          >
            {key === "login" ? "เข้าสู่ระบบ" : "สมัครใหม่"}
          </button>
        ))}
      </div>

      <form className={`${ui.card} ${ui.form}`} onSubmit={onSubmit}>
        {mode === "register" && (
          <label className={ui.field}>
            ชื่อที่แสดงในอันดับ
            <input
              className={ui.input}
              name="displayName"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              maxLength={40}
              placeholder="เช่น หูทอง"
              autoComplete="nickname"
            />
          </label>
        )}
        <label className={ui.field}>
          อีเมล
          <input
            className={ui.input}
            type="email"
            name="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
          />
        </label>
        <label className={ui.field}>
          รหัสผ่าน
          <input
            className={ui.input}
            type="password"
            name="password"
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </label>

        {error && (
          <p className={ui.error} role="alert">
            {error}
          </p>
        )}

        <button type="submit" className={ui.button} disabled={busy}>
          {busy ? "กำลังดำเนินการ…" : mode === "login" ? "เข้าสู่ระบบ" : "สมัครสมาชิก"}
        </button>

        {mode === "login" && (
          <Link href="/forgot" className={ui.link}>
            ลืมรหัสผ่าน?
          </Link>
        )}
      </form>

      <p className={ui.muted}>ความคืบหน้าที่เล่นไว้ในเครื่องนี้จะถูกย้ายเข้าบัญชีให้อัตโนมัติ</p>
    </div>
  );
}
