"use client";

import { useEffect, useRef, useState } from "react";
import { PlayerAvatar } from "@/components/ui/PlayerAvatar";
import styles from "./LavaResults.module.css";

type Player = {
  id: string;
  name: string;
  score: number;
  alive: boolean;
  avatarUrl?: string | null;
};

type RoundResult = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  answerMs: number | null;
  correct: boolean;
  points: number;
  alive: boolean;
};

type ResultRoom = {
  phase: "reveal" | "finished";
  round: number;
  totalRounds: number;
  solution: string | null;
  solutionArtist?: string | null;
  solutionArtworkUrl?: string | null;
  lava: number;
  winner: string | null;
  you: string;
  players: Player[];
  roundResults?: RoundResult[];
};

function RevealedSong({ room, final }: { room: ResultRoom; final: boolean }) {
  const [failedArtwork, setFailedArtwork] = useState<string | null>(null);
  const artwork = room.solutionArtworkUrl;
  return (
    <div className={styles.songReveal}>
      <div className={styles.songArtwork}>
        {artwork && failedArtwork !== artwork ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote iTunes artwork
          <img src={artwork} alt="" width={112} height={112} onError={() => setFailedArtwork(artwork)} />
        ) : (
          <span aria-hidden="true">♫</span>
        )}
      </div>
      <div className={styles.songDetails}>
        <p className={styles.answerLabel}>{final ? "เพลงสุดท้าย" : "เฉลยเพลง"}</p>
        {final ? (
          <h3>{room.solution ?? "กำลังเฉลย…"}</h3>
        ) : (
          <h2 id="lava-result-title" tabIndex={-1}>
            {room.solution ?? "กำลังเฉลย…"}
          </h2>
        )}
        {room.solutionArtist && <p className={styles.songArtist}>{room.solutionArtist}</p>}
      </div>
    </div>
  );
}

function elapsed(milliseconds: number | null) {
  if (milliseconds === null) return "—";
  return `${(milliseconds / 1000).toFixed(2)} วิ`;
}

function resultText(result: RoundResult, fastest: boolean) {
  if (result.correct) return fastest && result.answerMs !== null ? "เร็วที่สุด · ตอบถูก" : "ตอบถูก";
  if (result.answerMs === null) return "หมดเวลา";
  return "ตอบผิด";
}

function RoundRanking({ results, you }: { results: RoundResult[]; you: string }) {
  const fastestCorrect = results.findIndex((result) => result.correct && result.answerMs !== null);
  return (
    <ol className={styles.roundRanking} aria-label="ผลความเร็วของรอบนี้">
      {results.map((result, index) => (
        <li
          key={result.id}
          className={`${result.id === you ? styles.yourResult : ""} ${
            result.correct ? "" : result.answerMs === null ? styles.timeout : styles.incorrect
          }`}
        >
          <span className={styles.position}>{index + 1}</span>
          <PlayerAvatar
            id={result.id}
            name={result.name}
            avatarUrl={result.avatarUrl}
            className={styles.avatar}
          />
          <span className={styles.resultName}>
            <strong>{result.name}</strong>
            <small className={index === fastestCorrect ? styles.fastest : ""}>
              {resultText(result, index === fastestCorrect)}
              {!result.alive && " · ตกลาวา"}
            </small>
          </span>
          <span className={styles.elapsed}>{elapsed(result.answerMs)}</span>
          <b className={result.correct ? styles.points : styles.noPoints}>{`+${result.points} แต้ม`}</b>
        </li>
      ))}
    </ol>
  );
}

function Podium({ players, winner }: { players: Player[]; winner: string | null }) {
  const top = players.slice(0, 3);
  const medals = ["🥇", "🥈", "🥉"];
  return (
    <>
      <div className={styles.winnerBanner}>
        <span aria-hidden="true">{winner ? "🏆" : "🌋"}</span>
        <div>
          <p>เกมจบแล้ว</p>
          <h2 id="lava-result-title" tabIndex={-1}>
            {winner
              ? `${players.find((player) => player.id === winner)?.name ?? "ผู้รอดคนสุดท้าย"} ชนะ!`
              : "ไม่มีผู้รอดชีวิต"}
          </h2>
        </div>
      </div>
      <ol
        className={`${styles.podium} ${top.length === 2 ? styles.twoPlaces : top.length === 1 ? styles.onePlace : ""}`}
        aria-label="อันดับสุดท้าย"
      >
        {top.map((player, index) => (
          <li key={player.id} className={player.id === winner ? styles.champion : ""}>
            <span className={styles.medal} aria-label={`อันดับ ${index + 1}`}>
              {medals[index]}
            </span>
            <PlayerAvatar
              id={player.id}
              name={player.name}
              avatarUrl={player.avatarUrl}
              className={styles.podiumAvatar}
            />
            <strong>{player.name}</strong>
            <b>{player.score} แต้ม</b>
            <span className={styles.podiumBase}>{index + 1}</span>
          </li>
        ))}
      </ol>
      <p className={styles.scoreRanking}>อันดับเรียงผู้รอดก่อน แล้วตามคะแนนรวม</p>
      {players.length > 3 && (
        <ol className={styles.remainingRanking} start={4} aria-label="อันดับผู้เล่นที่เหลือ">
          {players.slice(3).map((player, index) => (
            <li key={player.id}>
              <span className={styles.remainingPosition}>{index + 4}.</span>
              <span>{player.name}</span>
              <b>{player.score} แต้ม</b>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function LavaResults({
  room,
  remaining,
  onLeave,
  canRestart,
  onRestart,
  onDismiss,
  error,
  busy,
}: {
  room: ResultRoom;
  remaining: number;
  onLeave: () => void;
  canRestart: boolean;
  onRestart: () => void;
  onDismiss: () => void;
  error?: string;
  busy: boolean;
}) {
  const modalRef = useRef<HTMLDialogElement>(null);
  const final = room.phase === "finished";
  const results = room.roundResults ?? [];
  const nextSeconds = Math.max(0, Math.ceil(remaining));

  useEffect(() => {
    const modal = modalRef.current;
    if (!modal) return;
    modal.showModal();
    modal.querySelector<HTMLElement>("#lava-result-title")?.focus({ preventScroll: true });
    modal.scrollTop = 0;
    return () => modal.close();
  }, []);

  return (
    <dialog
      ref={modalRef}
      className={`${styles.modal} ${final ? styles.final : styles.reveal} ${final && room.winner ? styles.celebration : ""}`}
      aria-labelledby="lava-result-title"
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <button
        type="button"
        className={styles.dismissButton}
        aria-label="ปิดผลรอบและดูอันดับ"
        onClick={onDismiss}
      >
        ×
      </button>
      {final ? (
        <>
          {room.winner && <div className={styles.confetti} aria-hidden="true" />}
          <Podium players={room.players} winner={room.winner} />
          {room.solution && <RevealedSong room={room} final />}
          {results.length > 0 && (
            <section className={styles.lastRound} aria-label="ผลรอบสุดท้าย">
              <h3>ผลรอบสุดท้าย</h3>
              <RoundRanking results={results} you={room.you} />
            </section>
          )}
          {error && (
            <p className={styles.actionError} role="alert">
              {error}
            </p>
          )}
          {canRestart ? (
            <div className={styles.finalActions}>
              <button className={styles.restartButton} type="button" disabled={busy} onClick={onRestart}>
                เล่นอีกครั้ง
              </button>
              <button className={styles.leaveButton} type="button" disabled={busy} onClick={onLeave}>
                ออกจากห้อง
              </button>
            </div>
          ) : (
            <div className={styles.guestFinishActions}>
              <p>รอเจ้าของห้องกดเล่นอีกครั้ง หรือออกจากห้องได้เลย</p>
              <button className={styles.leaveButton} type="button" disabled={busy} onClick={onLeave}>
                ออกจากห้อง
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className={styles.revealHeader}>
            <span className={styles.roundBadge}>
              รอบ {room.round + 1}/{room.totalRounds}
            </span>
            <span className={styles.lavaBadge}>ลาวาสูง {room.lava} แต้ม</span>
          </div>
          <RevealedSong room={room} final={false} />
          <p className={styles.nextRound}>
            {nextSeconds > 0 ? (
              <>
                รอบถัดไปใน <b>{nextSeconds}</b> วินาที
              </>
            ) : (
              "กำลังเริ่มรอบถัดไป…"
            )}
          </p>
          <RoundRanking results={results} you={room.you} />
        </>
      )}
    </dialog>
  );
}
