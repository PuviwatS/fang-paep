"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/providers/AuthProvider";
import ui from "@/components/ui/Page.module.css";
import { PlayerAvatar } from "@/components/ui/PlayerAvatar";
import profileStyles from "./ProfileCard.module.css";
import { api, ApiRequestError } from "@/lib/api/client";
import type { Account } from "@/lib/api/types";
import { CATEGORIES } from "@/lib/constants";
import { formatBaht, formatPercent, formatThaiDate } from "@/lib/format";
import type { Category, PlayerStats } from "@/lib/types";

function errorText(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : "ทำรายการไม่สำเร็จ ลองอีกครั้ง";
}

export function AccountView() {
  const router = useRouter();
  const params = useSearchParams();
  const welcome = params.get("welcome");
  const processing = params.get("billing") === "processing";
  const { user, account, setAccount, signOut, refreshAccount } = useAuth();
  const paidActive =
    account?.isPlus &&
    (account.subscription?.provider === "stripe" || account.subscription?.provider === "stripe_promptpay");
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  useEffect(() => {
    if (!processing || paidActive) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      void refreshAccount();
      if (++attempts === 10) window.clearInterval(timer);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [processing, paidActive, refreshAccount]);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
      router.replace("/");
    } catch (error) {
      setSignOutError(errorText(error));
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className={ui.page}>
      <h1 className={ui.title}>บัญชีของฉัน</h1>
      {((paidActive && processing) || (welcome === "plus" && account?.isPlus)) && (
        <p className={ui.success}>ยินดีต้อนรับสู่พลัส! โฆษณาถูกปิดแล้ว และเล่นเกมย้อนหลังได้เลย</p>
      )}
      {processing && !paidActive && (
        <p className={ui.notice} role="status">
          กำลังรอ Stripe ยืนยันการชำระเงิน หากยังไม่อัปเดต ให้ลองรีเฟรชหน้านี้
        </p>
      )}
      {welcome === "1" && <p className={ui.success}>ยืนยันอีเมลเรียบร้อย ยินดีต้อนรับ!</p>}
      {!account ? (
        <p className={ui.muted}>กำลังโหลดข้อมูลบัญชี…</p>
      ) : (
        <>
          <ProfileCard account={account} email={user?.email ?? ""} onSaved={setAccount} />
          <SubscriptionCard account={account} onChanged={setAccount} />
          <StatsCard />
        </>
      )}
      <div className={ui.row}>
        <Link href="/account/password" className={ui.ghostButton}>
          เปลี่ยนรหัสผ่าน
        </Link>
        <button
          type="button"
          className={ui.ghostButton}
          disabled={signingOut}
          onClick={() => void handleSignOut()}
        >
          {signingOut ? "กำลังออกจากระบบ…" : "ออกจากระบบ"}
        </button>
      </div>
      {signOutError && <p className={ui.error}>{signOutError}</p>}
    </div>
  );
}

function ProfileCard({
  account,
  email,
  onSaved,
}: {
  account: Account;
  email: string;
  onSaved: (account: Account) => void;
}) {
  const [name, setName] = useState(account.profile?.displayName ?? "");
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const avatarUrl = avatar === undefined ? account.profile?.avatarUrl : avatar;

  async function selectPhoto(file: File | undefined) {
    if (!file) return;
    setMessage(null);
    setReading(true);
    try {
      if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 8 * 1024 * 1024)
        throw new Error("เลือกรูป JPG หรือ PNG ขนาดไม่เกิน 8 MB");
      const image = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 128;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("เปิดรูปไม่สำเร็จ");
        const side = Math.min(image.width, image.height);
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, 128, 128);
        ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.76);
        if (dataUrl.length > 28_000) throw new Error("รูปนี้มีรายละเอียดมากเกินไป ลองรูปอื่น");
        setAvatar(dataUrl);
      } finally {
        image.close();
      }
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "เปิดรูปไม่สำเร็จ" });
    } finally {
      if (fileRef.current) fileRef.current.value = "";
      setReading(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      onSaved(await api.patch<Account>("/api/account", { displayName: name, avatar }));
      setAvatar(undefined);
      setMessage({ ok: true, text: "บันทึกโปรไฟล์แล้ว" });
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={`${ui.card} ${ui.form}`} onSubmit={onSubmit}>
      <h2 className={ui.cardTitle}>แก้ไขโปรไฟล์</h2>
      <div className={profileStyles.preview}>
        <PlayerAvatar
          name={name}
          id={account.profile?.id}
          avatarUrl={avatarUrl}
          className={profileStyles.portrait}
        />
        <div className={profileStyles.controls}>
          <input
            ref={fileRef}
            className={profileStyles.file}
            id="profile-photo"
            type="file"
            accept="image/jpeg,image/png"
            disabled={busy || reading}
            onChange={(event) => void selectPhoto(event.target.files?.[0])}
          />
          <label className={ui.ghostButton} htmlFor="profile-photo">
            {reading ? "กำลังโหลดรูป…" : "เลือกรูปโปรไฟล์"}
          </label>
          {avatarUrl && (
            <button
              className={ui.ghostButton}
              type="button"
              disabled={busy || reading}
              onClick={() => setAvatar(null)}
            >
              ลบรูป
            </button>
          )}
          <p className={ui.muted}>JPG หรือ PNG ไม่เกิน 8 MB</p>
        </div>
      </div>
      <p className={ui.muted}>อีเมล: {email}</p>
      <label className={ui.field}>
        ชื่อที่แสดงในเกมและอันดับ
        <input
          className={ui.input}
          name="displayName"
          value={name}
          maxLength={40}
          required
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {message && <p className={message.ok ? ui.success : ui.error}>{message.text}</p>}
      <div className={ui.row}>
        <button
          type="submit"
          className={ui.button}
          disabled={
            busy ||
            reading ||
            !name.trim() ||
            (avatar === undefined && name.trim() === account.profile?.displayName)
          }
        >
          {busy ? "กำลังบันทึก…" : "บันทึกโปรไฟล์"}
        </button>
      </div>
    </form>
  );
}

function SubscriptionCard({
  account,
  onChanged,
}: {
  account: Account;
  onChanged: (account: Account) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subscription = account.subscription;

  async function run(path: string) {
    setBusy(true);
    setError(null);
    try {
      if (path === "/api/subscription/portal") {
        const { url } = await api.post<{ url: string }>(path);
        window.location.assign(url);
      } else onChanged(await api.post<Account>(path));
    } catch (requestError) {
      setError(errorText(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={ui.card} data-testid="subscription-card">
      <h2 className={ui.cardTitle}>
        สมาชิกพลัส {account.isPlus && <span className={ui.badge}>ใช้งานอยู่</span>}
      </h2>

      {!subscription || !account.isPlus ? (
        <>
          <p className={ui.muted}>ยังไม่ได้เป็นสมาชิก สมัครเพื่อปิดโฆษณาและเล่นเกมย้อนหลังได้ทุกวัน</p>
          <div className={ui.row}>
            <Link href="/pricing" className={ui.button}>
              ดูแพ็กเกจ
            </Link>
          </div>
        </>
      ) : (
        <>
          <p className={ui.muted}>
            {subscription.planName} · {formatBaht(subscription.priceThb)}/
            {subscription.billingInterval === "year" ? "ปี" : "เดือน"}
          </p>
          <p className={ui.muted}>
            {subscription.provider === "stripe_promptpay"
              ? `ชำระผ่าน PromptPay ใช้ได้ถึง ${formatThaiDate(subscription.currentPeriodEnd)} · ไม่มีการตัดเงินอัตโนมัติ`
              : subscription.cancelAtPeriodEnd
                ? `ยกเลิกแล้ว ใช้ได้ถึง ${formatThaiDate(subscription.currentPeriodEnd)}`
                : `ต่ออายุอัตโนมัติ ${formatThaiDate(subscription.currentPeriodEnd)}`}
          </p>
          {subscription.provider === "mock" && <p className={ui.notice}>โหมดทดสอบ: ยังไม่มีการตัดเงินจริง</p>}
          <div className={ui.row}>
            {subscription.provider === "stripe" ? (
              <button
                type="button"
                className={ui.ghostButton}
                disabled={busy}
                onClick={() => run("/api/subscription/portal")}
              >
                จัดการการชำระเงิน
              </button>
            ) : subscription.provider === "stripe_promptpay" ? (
              <span className={ui.muted}>เลือกแพ็กเกจใหม่ได้เมื่อหมดอายุ</span>
            ) : subscription.cancelAtPeriodEnd ? (
              <button
                type="button"
                className={ui.button}
                disabled={busy}
                onClick={() => run("/api/subscription/resume")}
              >
                กลับมาต่ออายุ
              </button>
            ) : (
              <button
                type="button"
                className={ui.ghostButton}
                disabled={busy}
                onClick={() => run("/api/subscription/cancel")}
              >
                ยกเลิกการต่ออายุ
              </button>
            )}
          </div>
        </>
      )}
      {error && <p className={ui.error}>{error}</p>}
    </section>
  );
}

function StatsCard() {
  const [category, setCategory] = useState<Category>("all");
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setStats(null);
    setError(null);
    api
      .get<PlayerStats>(`/api/stats?category=${category}`)
      .then((data) => active && setStats(data))
      .catch((requestError) => active && setError(errorText(requestError)));
    return () => {
      active = false;
    };
  }, [category]);

  const items = stats
    ? [
        { label: "เล่น", value: String(stats.played) },
        { label: "ชนะ", value: formatPercent(stats.wins, stats.played) },
        { label: "ติดกัน", value: String(stats.streak) },
        { label: "สูงสุด", value: String(stats.bestStreak) },
      ]
    : [];

  return (
    <section className={ui.card}>
      <h2 className={ui.cardTitle}>สถิติของฉัน</h2>
      <div className={ui.tabs}>
        {CATEGORIES.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === category ? `${ui.tab} ${ui.tabActive}` : ui.tab}
            onClick={() => setCategory(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {error ? (
        <p className={ui.error}>{error}</p>
      ) : !stats ? (
        <p className={ui.muted}>กำลังโหลด…</p>
      ) : (
        <div className={ui.statGrid}>
          {items.map((item) => (
            <div key={item.label}>
              <span className={ui.statValue}>{item.value}</span>
              <span className={ui.statLabel}>{item.label}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
