"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAudioClip } from "@/hooks/useAudioClip";
import { useAuth } from "@/components/providers/AuthProvider";
import { api } from "@/lib/api/client";
import Link from "next/link";
import { PlayerAvatar } from "@/components/ui/PlayerAvatar";
import { LavaResults } from "./LavaResults";
import ui from "@/components/ui/Page.module.css";
import styles from "./lava.module.css";

const difficultyOptions = {
  easy: { label: "ง่าย", description: "16 วิ · ลาวาขึ้นช้า" },
  normal: { label: "ปกติ", description: "12 วิ · ลาวาปานกลาง" },
  hard: { label: "ยาก", description: "9 วิ · ลาวาขึ้นเร็ว" },
} as const;
type Difficulty = keyof typeof difficultyOptions;
type Room = {
  artist: string;
  difficulty: Difficulty;
  clipSeconds: number;
  phase: "lobby" | "round" | "reveal" | "finished";
  round: number;
  totalRounds: number;
  startsAt: number;
  deadline: number;
  now: number;
  you: string;
  host: string;
  winner: string | null;
  picked: number | null;
  solved: boolean;
  lava: number;
  nextLava: number;
  roundPoints: number;
  matchId: string | null;
  maxPlayers: number;
  configuredTotalRounds: 4 | 6 | 8;
  players: { id: string; name: string; alive: boolean; score: number; avatarUrl?: string | null }[];
  roundResults?: {
    id: string;
    name: string;
    avatarUrl?: string | null;
    answerMs: number | null;
    correct: boolean;
    points: number;
    alive: boolean;
  }[];
  clip: string | null;
  choices: { id: number; title: string }[];
  solution: string | null;
  solutionArtist?: string | null;
  solutionArtworkUrl?: string | null;
};
type Membership = { code: string; token: string };
const storageKey = "fangpap:lava-room";
function Avatar({ id, name, avatarUrl }: { id: string; name: string; avatarUrl?: string | null }) {
  return <PlayerAvatar id={id} name={name} avatarUrl={avatarUrl} className={styles.avatar} />;
}

function DifficultyPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: Difficulty;
  onChange: (value: Difficulty) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className={styles.difficultyPicker} disabled={disabled}>
      <legend>ระดับความยาก</legend>
      <div className={styles.difficultyChoices}>
        {(Object.keys(difficultyOptions) as Difficulty[]).map((level) => (
          <button type="button" key={level} aria-pressed={level === value} onClick={() => onChange(level)}>
            {difficultyOptions[level].label}
          </button>
        ))}
      </div>
      <span className={ui.muted}>{difficultyOptions[value ?? "normal"].description}</span>
    </fieldset>
  );
}

class RoomError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, body?: object, token?: string, signal?: AbortSignal): Promise<T> {
  const headers = new Headers();
  if (token) headers.set("X-Room-Token", token);
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(`/api/lava${path}`, {
    headers,
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new RoomError(result?.error?.message ?? "เชื่อมต่อห้องไม่ได้ ลองอีกครั้ง", response.status);
  }
  return response.json() as Promise<T>;
}

export function LavaRoom() {
  const { ready: authReady, user, account } = useAuth();
  const [name, setName] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("normal");
  const [code, setCode] = useState("");
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [membership, setMembership] = useState<Membership | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [dismissedResult, setDismissedResult] = useState<string | null>(null);
  const [clock, setClock] = useState(0);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [shareLink, setShareLink] = useState("");
  const [kickTarget, setKickTarget] = useState<{ id: string; name: string } | null>(null);
  const requestVersion = useRef(0);
  const entering = useRef(false);
  const attemptedInvite = useRef<string | null>(null);
  const submitting = useRef(false);
  const clockOffset = useRef(0);
  const { play, stop, isPlaying, error: audioError } = useAudioClip(room?.clip ?? null);
  const playerName = account?.profile?.displayName ?? name;
  const canEnter = authReady && !!playerName.trim();

  const clearInvite = useCallback(() => {
    setInviteCode(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has("room")) {
      url.searchParams.delete("room");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  useEffect(() => {
    const rawInvite = new URLSearchParams(window.location.search).get("room");
    const invited = rawInvite?.trim().toUpperCase();
    if (invited && /^[A-F0-9]{8}$/.test(invited)) {
      setCode(invited);
      setInviteCode(invited);
    } else if (rawInvite !== null) {
      setError("ลิงก์เชิญไม่ถูกต้อง กรุณาตรวจสอบรหัสห้อง");
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Membership | null;
      if (saved && /^[A-F0-9]{8}$/.test(saved.code) && /^[a-f0-9]{64}$/.test(saved.token)) {
        setMembership(saved);
        if (saved.code === invited) clearInvite();
      }
    } catch {
      /* Storage may be unavailable. */
    }
    setReady(true);
  }, [clearInvite]);

  async function copyInvite(kind: "code" | "link") {
    if (!membership) return;
    const url = new URL("/lava", window.location.origin);
    url.searchParams.set("room", membership.code);
    setCopied(null);
    setShareLink("");
    try {
      await navigator.clipboard.writeText(kind === "link" ? url.href : membership.code);
      setCopied(kind);
    } catch {
      if (kind === "link") setShareLink(url.href);
      else setError("คัดลอกอัตโนมัติไม่ได้ กรุณาคัดลอกรหัสห้องด้วยตนเอง");
    }
  }

  useEffect(() => {
    if (!membership) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll(current: Membership) {
      const version = requestVersion.current;
      const sent = Date.now();
      let delay = 1800;
      try {
        const next = await request<Room>(
          `/rooms/${current.code}`,
          undefined,
          current.token,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (version === requestVersion.current && !submitting.current) {
          const received = Date.now();
          clockOffset.current = next.now - (sent + received) / 2;
          setClock(received + clockOffset.current);
          setRoom(next);
          setConnectionError("");
          if (next.phase === "finished") delay = 2500;
        }
        if (next.phase === "round" || next.phase === "reveal") delay = 800;
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof RoomError && [403, 404].includes(failure.status)) {
          clearRoom();
          setError(failure.status === 403 ? "คุณถูกนำออกจากห้องโดยเจ้าของห้อง" : failure.message);
          return;
        }
        setConnectionError("กำลังเชื่อมต่อห้องอีกครั้ง…");
        delay = 2500;
      }
      timer = setTimeout(() => void poll(current), delay);
    }
    void poll(membership);
    const tick = setInterval(() => setClock(Date.now() + clockOffset.current), 100);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [membership]);

  function clearRoom() {
    requestVersion.current++;
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* Storage may be unavailable. */
    }
    setMembership(null);
    setRoom(null);
    setDismissedResult(null);
    setError("");
    setConnectionError("");
    setCopied(null);
    setShareLink("");
    setKickTarget(null);
  }

  async function leave() {
    if (!membership || busy) return;
    setBusy(true);
    try {
      await request(`/rooms/${membership.code}/leave`, {}, membership.token);
      clearRoom();
    } catch (failure) {
      if (failure instanceof RoomError && [403, 404].includes(failure.status)) clearRoom();
      else setError("ออกจากห้องไม่ได้ ลองอีกครั้ง");
    } finally {
      setBusy(false);
    }
  }

  const enterRoom = useCallback(
    async (join: boolean) => {
      if (entering.current || busy || !canEnter || (join && !/^[A-F0-9]{8}$/.test(code))) return;
      entering.current = true;
      setBusy(true);
      setError("");
      try {
        const result = await api.post<Membership & { room: Room }>(
          join ? `/api/lava/rooms/${code.toUpperCase()}/join` : "/api/lava/rooms",
          { name: playerName, difficulty },
        );
        const current = { code: result.code, token: result.token };
        try {
          sessionStorage.setItem(storageKey, JSON.stringify(current));
        } catch {
          /* Storage may be unavailable. */
        }
        setClock(result.room.now);
        setRoom(result.room);
        setMembership(current);
        clearInvite();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "เข้าห้องไม่สำเร็จ");
      } finally {
        entering.current = false;
        setBusy(false);
      }
    },
    [busy, canEnter, clearInvite, code, difficulty, playerName],
  );

  useEffect(() => {
    if (
      !ready ||
      !authReady ||
      !user ||
      !account?.profile ||
      membership ||
      !inviteCode ||
      busy ||
      attemptedInvite.current === inviteCode
    )
      return;
    attemptedInvite.current = inviteCode;
    void enterRoom(true);
  }, [ready, authReady, user, account?.profile, membership, inviteCode, busy, enterRoom]);

  function enter(event: FormEvent<HTMLFormElement>, join: boolean) {
    event.preventDefault();
    void enterRoom(join);
  }

  async function send(action: "start" | "answer" | "settings" | "kick" | "restart", body: object = {}) {
    if (!membership || submitting.current) return;
    requestVersion.current++;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await request<Room>(`/rooms/${membership.code}/${action}`, body, membership.token);
      setRoom(next);
      setClock(next.now);
      if (action === "restart" || action === "start") setDismissedResult(null);
      if (action === "kick") setKickTarget(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "ส่งคำตอบไม่สำเร็จ");
    } finally {
      requestVersion.current++;
      submitting.current = false;
      setBusy(false);
    }
  }

  const active = room?.phase === "round" && clock >= room.startsAt && clock < room.deadline;
  const countdown = room?.phase === "round" && clock < room.startsAt;
  const remaining = room ? Math.max(0, Math.ceil((room.deadline - clock) / 1000)) : 0;
  const resultKey = room && `${room.matchId ?? "first"}-${room.round}-${room.phase}-${room.startsAt}`;
  const you = room?.players.find((player) => player.id === room.you);
  const ceiling = room ? Math.max(20, (room.round + 1) * 10 + 5, room.nextLava + 5) : 20;
  const lanes = room ? [...room.players].sort((a, b) => a.id.localeCompare(b.id)) : [];
  useEffect(() => {
    if (active) void play(room?.clipSeconds ?? 12);
    else stop();
    return stop;
  }, [active, play, stop, room?.clipSeconds]);

  return (
    <div className={`${ui.page} ${styles.gamePage}`} data-lava-page>
      <div className={styles.heading}>
        <h1 className={styles.gameTitle}>หนีลาวา</h1>
        <p className={ui.muted}>ทายเพลงให้เร็ว สะสมแต้มเพื่อปีนหนีลาวา</p>
      </div>
      {error && (
        <p className={ui.error} role="alert">
          {error}
        </p>
      )}
      {connectionError && (
        <p className={ui.notice} role="status">
          {connectionError}
        </p>
      )}
      {!ready || (membership && !room) ? (
        <p className={ui.muted}>กำลังเข้าห้อง…</p>
      ) : !membership || !room ? (
        <section className={styles.entry}>
          <div className={styles.entryHero}>
            <div className={styles.record} aria-hidden="true">
              <span>♫</span>
            </div>
            <h2>{inviteCode ? "เพื่อนชวนคุณมาเล่น!" : "พร้อมแข่งกับเพื่อน?"}</h2>
            <p className={ui.muted}>{inviteCode ? "หนีลาวา · ห้อง " + inviteCode : "สุ่มเพลงไทย · 2–8 คน"}</p>
          </div>
          {user && account?.profile ? (
            <div className={styles.profilePreview}>
              <Avatar id={account.profile.id} name={playerName} avatarUrl={account.profile.avatarUrl} />
              <strong>{playerName}</strong>
              <Link href="/account" className={ui.link}>
                แก้ไขโปรไฟล์
              </Link>
            </div>
          ) : (
            <label className={ui.field}>
              ชื่อในห้อง
              <input
                className={ui.input}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={24}
                autoComplete="nickname"
              />
            </label>
          )}
          {inviteCode ? (
            <form className={ui.form} onSubmit={(event) => void enter(event, true)}>
              <button className={ui.button} disabled={busy || !canEnter}>
                {busy ? "กำลังเข้าห้อง…" : "เข้าห้องเพื่อน"}
              </button>
              <button type="button" className={ui.ghostButton} disabled={busy} onClick={clearInvite}>
                สร้างห้องหรือกรอกรหัสอื่น
              </button>
            </form>
          ) : (
            <div className={styles.options}>
              <form className={ui.card} onSubmit={(event) => void enter(event, false)}>
                <h2 className={ui.cardTitle}>สร้างห้อง</h2>
                <p className={ui.muted}>เปิดห้องใหม่แล้วส่งลิงก์หรือรหัสให้เพื่อน</p>
                <DifficultyPicker value={difficulty} onChange={setDifficulty} />
                <button className={ui.button} disabled={busy || !canEnter}>
                  สร้างห้อง
                </button>
              </form>
              <form className={ui.card} onSubmit={(event) => void enter(event, true)}>
                <h2 className={ui.cardTitle}>เข้าห้องเพื่อน</h2>
                <label className={ui.field}>
                  รหัสห้อง
                  <input
                    className={ui.input}
                    value={code}
                    onChange={(e) =>
                      setCode(
                        e.target.value
                          .toUpperCase()
                          .replace(/[^A-F0-9]/g, "")
                          .slice(0, 8),
                      )
                    }
                    maxLength={8}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <button className={ui.ghostButton} disabled={busy || !canEnter || code.length !== 8}>
                  เข้าห้อง
                </button>
              </form>
            </div>
          )}
        </section>
      ) : (
        <>
          {inviteCode && inviteCode !== membership.code && (
            <div className={ui.notice}>
              เพื่อนเชิญเข้าห้อง {inviteCode} · ออกจากห้องปัจจุบันก่อนเพื่อเข้าห้องใหม่
              <div className={ui.row}>
                <button className={ui.ghostButton} disabled={busy} onClick={() => void leave()}>
                  ออกจากห้องแล้วเข้าห้องที่เชิญ
                </button>
                <button className={ui.ghostButton} onClick={clearInvite}>
                  อยู่ห้องเดิม
                </button>
              </div>
            </div>
          )}
          {room.phase === "lobby" ? (
            <section className={styles.lobby} aria-label="ห้องรอผู้เล่น">
              <div className={styles.lobbyTop}>
                <span>ห้องรอผู้เล่น</span>
                <strong>
                  {room.players.length}/{room.maxPlayers ?? 8} คน
                </strong>
              </div>
              <div className={styles.circle}>
                {Array.from({ length: room.maxPlayers ?? 8 }, (_, seat) => {
                  const player = room.players[seat];
                  const angle = ((seat * (360 / (room.maxPlayers ?? 8)) - 90) * Math.PI) / 180;
                  return (
                    <div
                      key={player?.id ?? `empty-${seat}`}
                      className={styles.seat}
                      style={{ left: `${50 + 38 * Math.cos(angle)}%`, top: `${50 + 38 * Math.sin(angle)}%` }}
                    >
                      {player ? (
                        <div className={styles.arrival}>
                          <Avatar id={player.id} name={player.name} avatarUrl={player.avatarUrl} />
                          <strong>{player.name}</strong>
                          <small>
                            {player.id === room.host
                              ? "เจ้าของห้อง"
                              : player.id === room.you
                                ? "คุณ"
                                : "พร้อม"}
                          </small>
                        </div>
                      ) : (
                        <>
                          <div className={styles.emptyAvatar}>+</div>
                          <small>ว่าง</small>
                        </>
                      )}
                    </div>
                  );
                })}
                <div className={styles.centerRoom}>
                  <span>รหัสห้อง</span>
                  <strong className={styles.code}>{membership.code}</strong>
                  <button className={ui.ghostButton} onClick={() => void copyInvite("code")}>
                    {copied === "code" ? "คัดลอกรหัสแล้ว" : "คัดลอกรหัส"}
                  </button>
                  <b>รวมเพลงไทย</b>
                </div>
              </div>
              <div className={styles.lobbyBottom}>
                <button
                  type="button"
                  className={`${ui.button} ${styles.inviteButton}`}
                  onClick={() => void copyInvite("link")}
                >
                  {copied === "link" ? "✓ คัดลอกลิงก์แล้ว" : "คัดลอกลิงก์เชิญเพื่อน"}
                </button>
                {shareLink && (
                  <label className={styles.shareLink}>
                    คัดลอกลิงก์นี้ส่งให้เพื่อน
                    <input
                      className={ui.input}
                      value={shareLink}
                      readOnly
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                )}
                {room.host === room.you ? (
                  <section className={styles.hostControls} aria-label="ตั้งค่าห้อง">
                    <h2>ตั้งค่าห้อง</h2>
                    <DifficultyPicker
                      value={room.difficulty}
                      disabled={busy}
                      onChange={(value) => void send("settings", { difficulty: value })}
                    />
                    <label>
                      จำนวนเพลง
                      <select
                        value={room.configuredTotalRounds ?? 8}
                        disabled={busy}
                        onChange={(event) =>
                          void send("settings", { totalRounds: Number(event.target.value) })
                        }
                      >
                        {[4, 6, 8].map((value) => (
                          <option key={value} value={value}>
                            {value} เพลง
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      จำนวนผู้เล่นสูงสุด
                      <select
                        value={room.maxPlayers ?? 8}
                        disabled={busy}
                        onChange={(event) =>
                          void send("settings", { maxPlayers: Number(event.target.value) })
                        }
                      >
                        {Array.from({ length: 7 }, (_, index) => index + 2).map((value) => (
                          <option key={value} value={value} disabled={value < room.players.length}>
                            {value} คน
                          </option>
                        ))}
                      </select>
                    </label>
                    {room.players.length > 1 && (
                      <div className={styles.memberManagement}>
                        <span>จัดการสมาชิก</span>
                        <ul className={styles.memberList}>
                          {room.players
                            .filter((player) => player.id !== room.you)
                            .map((player) => (
                              <li key={player.id}>
                                <Avatar id={player.id} name={player.name} avatarUrl={player.avatarUrl} />
                                <strong>{player.name}</strong>
                                <button
                                  type="button"
                                  className={styles.kickButton}
                                  disabled={busy}
                                  onClick={() => setKickTarget({ id: player.id, name: player.name })}
                                >
                                  นำออก
                                </button>
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                  </section>
                ) : (
                  <div className={styles.guestSettings}>
                    <p className={styles.difficultyStatus}>
                      ระดับ {difficultyOptions[room.difficulty ?? "normal"].label}
                    </p>
                    <p>
                      {room.configuredTotalRounds ?? 8} เพลง · สูงสุด {room.maxPlayers ?? 8} คน
                    </p>
                  </div>
                )}
                {kickTarget && (
                  <div className={styles.kickConfirm} role="group" aria-label="ยืนยันการนำผู้เล่นออก">
                    <span>นำ {kickTarget.name} ออกจากห้อง?</span>
                    <button
                      type="button"
                      className={ui.ghostButton}
                      disabled={busy}
                      onClick={() => setKickTarget(null)}
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      className={styles.confirmKick}
                      disabled={busy}
                      onClick={() => void send("kick", { playerId: kickTarget.id })}
                    >
                      นำออก
                    </button>
                  </div>
                )}
                {room.host === room.you ? (
                  <button
                    className={ui.button}
                    disabled={busy || room.players.length < 2}
                    onClick={() => void send("start")}
                  >
                    เริ่มเกม
                  </button>
                ) : (
                  <p className={ui.muted}>รอเจ้าของห้องเริ่มเกม</p>
                )}
                <p className={ui.muted}>
                  {room.players.length < 2 ? "ส่งรหัสให้เพื่อนอย่างน้อย 1 คน" : "ทายเร็ว สะสมแต้ม หนีลาวา"}
                </p>
              </div>
            </section>
          ) : (
            <section className={styles.arena} aria-label="ผู้เล่นในห้อง">
              <div className={styles.roomLine}>
                <h2>{room.artist}</h2>
                <span>
                  {difficultyOptions[room.difficulty ?? "normal"].label} · {room.players.length}/
                  {room.maxPlayers ?? 8} คน
                </span>
              </div>
              {
                <>
                  <div className={styles.roomLine}>
                    <strong className={styles.lavaLabel}>ลาวา {room.lava} แต้ม</strong>
                    {room.phase !== "finished" && (
                      <span className={ui.muted}>ระดับถัดไป {room.nextLava} แต้ม</span>
                    )}
                  </div>
                  <div className={styles.tower} aria-label="ระดับความสูงของผู้เล่นเทียบกับลาวา">
                    <div className={styles.lava} style={{ height: `${(room.lava / ceiling) * 100}%` }} />
                    {room.lava > 0 && (
                      <div
                        key={room.lava}
                        className={styles.lavaSurge}
                        aria-hidden="true"
                        style={{ bottom: `${(room.lava / ceiling) * 100}%` }}
                      />
                    )}
                    {room.phase !== "finished" && (
                      <div
                        className={styles.nextLava}
                        style={{ bottom: `${(room.nextLava / ceiling) * 100}%` }}
                      />
                    )}
                    {lanes.map((player) => (
                      <div key={player.id} className={styles.lane}>
                        <div
                          className={`${styles.platform} ${!player.alive ? styles.sunken : ""}`}
                          style={{ bottom: `${(player.score / ceiling) * 100}%` }}
                        >
                          <span className={styles.platformScore}>{player.score}</span>
                          <Avatar id={player.id} name={player.name} avatarUrl={player.avatarUrl} />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              }
              <ul className={styles.players}>
                {room.players.map((player, index) => (
                  <li key={player.id} className={player.alive ? styles.survivor : styles.fallen}>
                    <Avatar id={player.id} name={player.name} avatarUrl={player.avatarUrl} />
                    <strong>
                      {`${index + 1}. `}
                      {player.name}
                    </strong>
                    <b>{player.score} แต้ม</b>
                    <span>
                      {!player.alive
                        ? "ตกลาวา"
                        : player.id === room.you
                          ? "คุณ"
                          : player.id === room.host
                            ? "เจ้าของห้อง"
                            : "อยู่ในเกม"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(room.phase === "reveal" || room.phase === "finished") && dismissedResult !== resultKey && (
            <LavaResults
              key={resultKey}
              room={{ ...room, phase: room.phase }}
              remaining={remaining}
              busy={busy}
              error={error}
              onLeave={() => void leave()}
              canRestart={room.host === room.you}
              onRestart={() => void send("restart")}
              onDismiss={() => setDismissedResult(resultKey)}
            />
          )}
          {(room.phase === "reveal" || room.phase === "finished") && dismissedResult === resultKey && (
            <section className={`${ui.card} ${styles.roundCard}`}>
              <h2 className={ui.cardTitle}>{room.phase === "finished" ? "เกมจบแล้ว" : "อันดับสะสม"}</h2>
              {room.phase === "reveal" && <p className={ui.muted}>รอบถัดไปใน {remaining} วินาที</p>}
              <button className={ui.button} onClick={() => setDismissedResult(null)}>
                {room.phase === "finished" ? "ดูผลการแข่งขัน" : "ดูผลรอบและเฉลยเพลง"}
              </button>
              {room.phase === "finished" && room.host === room.you && (
                <button className={ui.ghostButton} disabled={busy} onClick={() => void send("restart")}>
                  เล่นอีกครั้ง
                </button>
              )}
            </section>
          )}
          {room.phase === "round" && (
            <section className={`${ui.card} ${styles.roundCard}`}>
              <div className={styles.roomLine}>
                <h2 className={ui.cardTitle}>
                  รอบ {room.round + 1}/{room.totalRounds}
                </h2>
                <span className={styles.timer} aria-label="เวลาที่เหลือ">
                  {countdown ? Math.ceil((room.startsAt - clock) / 1000) : remaining} วิ
                </span>
              </div>
              <>
                <div className={ui.row}>
                  <button
                    className={ui.button}
                    disabled={!active}
                    onClick={() => (isPlaying ? stop() : void play(room.clipSeconds ?? 12))}
                  >
                    {isPlaying ? "หยุดฟัง" : "ฟังท่อนเพลง"}
                  </button>
                  <span className={ui.muted} role="status">
                    {countdown
                      ? "เตรียมตัว"
                      : !active
                        ? "หมดเวลา"
                        : !you?.alive
                          ? "ตกลาวาแล้ว · ดูเพื่อนเล่นต่อได้"
                          : room.picked !== null
                            ? room.solved
                              ? `ตอบถูก! +${room.roundPoints} แต้ม · รอเพื่อนตอบ`
                              : "ตอบผิด · รอเพื่อนตอบ"
                            : "เลือกเพลงให้ทัน"}
                  </span>
                </div>
                {audioError && (
                  <p className={ui.error} role="alert">
                    {audioError}
                  </p>
                )}
                <div className={styles.options}>
                  {room.choices.map((choice) => (
                    <button
                      key={choice.id}
                      type="button"
                      className={ui.ghostButton}
                      aria-pressed={room.picked === choice.id}
                      disabled={busy || !active || !you?.alive || room.picked !== null}
                      onClick={() => {
                        const answer = {
                          round: room.round,
                          songId: choice.id,
                          ...(room.matchId ? { matchId: room.matchId } : {}),
                        };
                        void send("answer", answer);
                      }}
                    >
                      {choice.title}
                    </button>
                  ))}
                </div>
              </>
            </section>
          )}
          {(room.phase !== "finished" || dismissedResult === resultKey) && (
            <div className={ui.row}>
              <button className={ui.ghostButton} disabled={busy} onClick={() => void leave()}>
                ออกจากห้อง
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
