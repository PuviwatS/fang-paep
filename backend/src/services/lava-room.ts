import { randomInt, randomUUID } from "node:crypto";

export type Song = {
  id: number;
  title: string;
  preview: string;
  artist?: string | null;
  artworkUrl?: string | null;
};
export type Player = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  credential: string;
  alive: boolean;
  time: number;
  score?: number;
  roundPoints?: number;
  solved: boolean;
  picked?: number;
  answerMs?: number;
  left?: boolean;
};

export type RoundResult = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  answerMs: number | null;
  correct: boolean;
  points: number;
  alive: boolean;
};

export const difficulties = {
  easy: { duration: 16000, rise: [1, 2, 3, 5] },
  normal: { duration: 12000, rise: [1, 3, 5, 10] },
  hard: { duration: 9000, rise: [2, 4, 7, 10] },
} as const;
export type Difficulty = keyof typeof difficulties;

function lavaHeight(room: Room, completedRounds: number) {
  const { rise } = difficulties[room.difficulty ?? "normal"];
  return Array.from({ length: completedRounds }, (_, round) => rise[Math.min(round, rise.length - 1)]).reduce(
    (sum, value) => sum + value,
    0,
  );
}

export function pointsForAnswer(elapsedMs: number) {
  return Math.max(1, Math.min(10, Math.round(10 - Math.max(0, elapsedMs - 1000) / 800)));
}

function rankPlayers(a: Player, b: Player) {
  return (
    Number(b.alive) - Number(a.alive) ||
    (b.score ?? 0) - (a.score ?? 0) ||
    a.time - b.time ||
    a.id.localeCompare(b.id)
  );
}
export type Room = {
  artist: string;
  difficulty?: Difficulty;
  phase: "lobby" | "round" | "reveal" | "finished";
  players: Player[];
  songs: Song[];
  round: number;
  startsAt: number;
  deadline: number;
  winner: string | null;
  choices?: number[];
  roundPlayerIds?: string[];
  roundResults?: RoundResult[];
  totalRounds?: 4 | 6 | 8;
  maxPlayers?: number;
  matchId?: string;
};

export function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function startRound(room: Room, now: number) {
  const target = room.songs[room.round];
  room.choices = shuffle([
    target,
    ...shuffle(room.songs.filter((song) => song.id !== target.id)).slice(0, 3),
  ]).map((song) => song.id);
  room.phase = "round";
  room.roundPlayerIds = room.players.filter((player) => player.alive).map((player) => player.id);
  delete room.roundResults;
  room.startsAt = now + 3000;
  room.deadline = room.startsAt + difficulties[room.difficulty ?? "normal"].duration;
  for (const player of room.players) {
    player.solved = false;
    player.roundPoints = 0;
    delete player.picked;
    delete player.answerMs;
  }
}

export function resetRoom(room: Room, songs: Song[]) {
  room.phase = "lobby";
  room.songs = songs;
  room.round = 0;
  room.startsAt = 0;
  room.deadline = 0;
  room.winner = null;
  room.matchId = randomUUID();
  delete room.choices;
  delete room.roundPlayerIds;
  delete room.roundResults;
  for (const player of room.players) {
    player.alive = true;
    player.time = 0;
    player.score = 0;
    player.roundPoints = 0;
    player.solved = false;
    delete player.left;
    delete player.picked;
    delete player.answerMs;
  }
}

function resolveRound(room: Room, now: number) {
  const participants =
    room.roundPlayerIds ?? room.players.filter((player) => player.alive).map((player) => player.id);
  const lava = lavaHeight(room, room.round + 1);
  for (const player of room.players) player.alive &&= (player.score ?? 0) >= lava;
  room.roundResults = participants
    .map((id) => room.players.find((player) => player.id === id))
    .filter((player): player is Player => Boolean(player))
    .map((player) => ({
      id: player.id,
      name: player.name,
      avatarUrl: player.avatarUrl ?? null,
      answerMs: player.answerMs ?? null,
      correct: player.solved,
      points: player.roundPoints ?? 0,
      alive: player.alive,
    }))
    .sort(
      (a, b) =>
        Number(b.correct) - Number(a.correct) ||
        Number(a.answerMs === null) - Number(b.answerMs === null) ||
        (a.answerMs ?? Number.MAX_SAFE_INTEGER) - (b.answerMs ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name),
    );
  const survivors = room.players.filter((player) => player.alive);
  if (survivors.length <= 1 || room.round + 1 === room.songs.length) {
    survivors.sort(rankPlayers);
    room.winner = survivors[0]?.id ?? null;
    room.phase = "finished";
  } else {
    room.phase = "reveal";
    room.deadline = now + 7000;
  }
}

export function advance(room: Room, now: number): boolean {
  if (room.phase === "reveal") {
    if (now < room.deadline) return false;
    room.round++;
    startRound(room, now);
    return true;
  }
  if (room.phase !== "round") return false;
  const participants =
    room.roundPlayerIds ?? room.players.filter((player) => player.alive).map((player) => player.id);
  const activeParticipants = participants.filter((id) =>
    room.players.some((player) => player.id === id && !player.left),
  );
  const allAnswered = activeParticipants.every((id) =>
    room.players.some((player) => player.id === id && player.picked !== undefined),
  );
  if (now < room.deadline && !allAnswered) return false;
  resolveRound(room, now);
  return true;
}

export function answer(room: Room, player: Player, round: number, pick: number, now: number) {
  if (
    room.phase !== "round" ||
    round !== room.round ||
    now < room.startsAt ||
    now >= room.deadline ||
    !player.alive ||
    player.picked !== undefined ||
    (room.choices && !room.choices.includes(pick))
  )
    return false;
  player.picked = pick;
  player.answerMs = now - room.startsAt;
  player.solved = room.songs[round].id === pick;
  if (player.solved) {
    const elapsed = player.answerMs;
    player.time += elapsed;
    player.roundPoints = pointsForAnswer(elapsed);
    player.score = (player.score ?? 0) + player.roundPoints;
  }
  advance(room, now);
  return true;
}

export function view(room: Room, player: Player, now: number) {
  const live = room.phase === "round";
  const target = room.songs[room.round];
  const revealed = room.phase === "reveal" || room.phase === "finished";
  const completedRounds = room.phase === "lobby" ? 0 : live ? room.round : room.round + 1;
  const difficulty = room.difficulty ?? "normal";
  const configuredTotalRounds = room.totalRounds ?? 8;
  const maxPlayers = room.maxPlayers ?? 8;
  return {
    artist: room.artist,
    difficulty,
    clipSeconds: difficulties[difficulty].duration / 1000,
    phase: room.phase,
    round: room.round,
    totalRounds: room.songs.length || configuredTotalRounds,
    configuredTotalRounds,
    maxPlayers,
    matchId: room.matchId ?? null,
    startsAt: room.startsAt,
    deadline: room.deadline,
    now,
    winner: room.winner,
    you: player.id,
    host: room.players.find((item) => !item.left)?.id ?? null,
    picked: player.picked ?? null,
    solved: player.solved,
    lava: lavaHeight(room, completedRounds),
    nextLava: lavaHeight(room, Math.min(completedRounds + 1, room.songs.length)),
    roundPoints: player.roundPoints ?? 0,
    roundResults: room.phase === "reveal" || room.phase === "finished" ? (room.roundResults ?? []) : [],
    players: (room.phase === "lobby" ? room.players : [...room.players].sort(rankPlayers)).map(
      ({ id, name, alive, score, avatarUrl }) => ({
        id,
        name,
        alive,
        score: score ?? 0,
        avatarUrl: avatarUrl ?? null,
      }),
    ),
    clip: live ? target.preview : null,
    choices: live
      ? (room.choices ?? []).map((id) => ({ id, title: room.songs.find((song) => song.id === id)!.title }))
      : [],
    solution: revealed ? (target?.title ?? null) : null,
    solutionArtist: revealed ? (target?.artist ?? null) : null,
    solutionArtworkUrl: revealed ? (target?.artworkUrl ?? null) : null,
  };
}
