import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { db, transaction } from "../../config/db";
import { AppError, asyncHandler } from "../../middleware/error";
import { optionalAuth, type AuthUser } from "../../middleware/auth";
import {
  advance,
  answer,
  shuffle,
  startRound,
  view,
  type Player,
  type Room,
  type Song,
} from "../../services/lava-room";

const router = Router();
const name = z.string().trim().min(1).max(40);
const difficulty = z.enum(["easy", "normal", "hard"]);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const codeSchema = z.string().regex(/^[A-F0-9]{8}$/);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const roomQuery = "SELECT state FROM private.lava_rooms WHERE code=$1 AND expires_at > now()";
const missing = () => new AppError("room_missing", "ไม่พบห้องหรือห้องหมดอายุแล้ว", 404);
const conflict = (message: string) => new AppError("room_conflict", message, 409);

async function newPlayer(displayName: string, user?: AuthUser) {
  const token = randomBytes(32).toString("hex");
  const profile = user
    ? (
        await db.query<{ display_name: string; has_avatar: boolean }>(
          "SELECT display_name, avatar_data IS NOT NULL AS has_avatar FROM profiles WHERE id=$1",
          [user.id],
        )
      ).rows[0]
    : undefined;
  const player: Player = {
    id: randomUUID(),
    name: profile?.display_name ?? displayName,
    avatarUrl: profile?.has_avatar ? `/api/avatars/${user!.id}` : null,
    credential: hash(token),
    alive: true,
    time: 0,
    score: 0,
    roundPoints: 0,
    solved: false,
  };
  return { player, token };
}

function member(room: Room, token: string | undefined) {
  const player =
    token && /^[a-f0-9]{64}$/.test(token)
      ? room.players.find((item) => item.credential === hash(token))
      : null;
  if (!player) throw new AppError("room_membership", "เข้าห้องด้วยรหัสเชิญก่อน", 403);
  return player;
}

async function updateRoom<T>(code: string, action: (room: Room, now: number, remove: () => void) => T) {
  return transaction(async (tx) => {
    const {
      rows: [row],
    } = await tx.query<{ state: Room }>(`${roomQuery} FOR UPDATE`, [code]);
    if (!row) throw missing();
    const before = JSON.stringify(row.state);
    const now = Date.now();
    advance(row.state, now);
    let removed = false;
    const result = action(row.state, now, () => {
      removed = true;
    });
    const after = JSON.stringify(row.state);
    if (removed) await tx.query("DELETE FROM private.lava_rooms WHERE code=$1", [code]);
    else if (before !== after)
      await tx.query("UPDATE private.lava_rooms SET state=$2 WHERE code=$1", [code, after]);
    return result;
  });
}

router.post(
  "/rooms",
  optionalAuth,
  rateLimit({ windowMs: 60000, limit: 12, standardHeaders: true, legacyHeaders: false }),
  asyncHandler(async (req, res) => {
    const input = z.object({ name, difficulty: difficulty.default("normal") }).parse(req.body);
    const { rows } = await db.query<Omit<Song, "id"> & { id: string }>(
      `SELECT DISTINCT ON (s.title) s.id::text,s.title,p.preview_url AS preview
     FROM songs s JOIN song_previews p ON p.song_id=s.id
     WHERE s.active ORDER BY s.title,s.id`,
    );
    if (rows.length < 4) throw new AppError("songs_unavailable", "มีเพลงพร้อมเล่นไม่พอ", 400);
    const { player, token } = await newPlayer(input.name, req.user);
    const room: Room = {
      artist: "รวมเพลงไทย",
      difficulty: input.difficulty,
      phase: "lobby",
      players: [player],
      songs: shuffle(rows.map(({ id, title, preview }) => ({ id: Number(id), title, preview }))).slice(0, 8),
      round: 0,
      startsAt: 0,
      deadline: 0,
      winner: null,
    };
    await db.query("DELETE FROM private.lava_rooms WHERE expires_at <= now()");
    for (let i = 0; i < 3; i++) {
      const code = randomBytes(4).toString("hex").toUpperCase();
      const result = await db.query(
        "INSERT INTO private.lava_rooms(code,state) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [code, JSON.stringify(room)],
      );
      if (result.rowCount) {
        res.status(201).json({ code, token, room: view(room, player, Date.now()) });
        return;
      }
    }
    throw new AppError("room_unavailable", "สร้างห้องไม่สำเร็จ ลองอีกครั้ง", 503);
  }),
);

router.post(
  "/rooms/:code/join",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const code = codeSchema.parse(req.params.code);
    const input = z.object({ name }).parse(req.body);
    const { player, token } = await newPlayer(input.name, req.user);
    const result = await updateRoom(code, (room, now) => {
      if (room.phase !== "lobby") throw conflict("ห้องนี้เริ่มเล่นแล้ว");
      if (room.players.length >= 8) throw conflict("ห้องเต็มแล้ว (8 คน)");
      if (room.players.some((item) => item.name.toLowerCase() === player.name.toLowerCase()))
        throw conflict("ชื่อนี้มีคนใช้ในห้องแล้ว");
      room.players.push(player);
      return { code, token, room: view(room, player, now) };
    });
    res.json(result);
  }),
);

router.post(
  "/rooms/:code/difficulty",
  asyncHandler(async (req, res) => {
    const input = z.object({ difficulty }).parse(req.body);
    res.json(
      await updateRoom(codeSchema.parse(req.params.code), (room, now) => {
        const player = member(room, req.get("X-Room-Token"));
        if (room.players[0] !== player)
          throw new AppError("host_only", "เจ้าของห้องเท่านั้นที่เปลี่ยนระดับได้", 403);
        if (room.phase !== "lobby") throw conflict("เกมเริ่มแล้ว");
        room.difficulty = input.difficulty;
        return view(room, player, now);
      }),
    );
  }),
);

router.get(
  "/rooms/:code",
  rateLimit({ windowMs: 60000, limit: 1800, standardHeaders: true, legacyHeaders: false }),
  asyncHandler(async (req, res) => {
    const code = codeSchema.parse(req.params.code);
    const token = req.get("X-Room-Token");
    const {
      rows: [row],
    } = await db.query<{ state: Room }>(roomQuery, [code]);
    if (!row) throw missing();
    const player = member(row.state, token);
    const now = Date.now();
    if (["round", "reveal"].includes(row.state.phase) && row.state.deadline <= now) {
      res.json(await updateRoom(code, (room, current) => view(room, member(room, token), current)));
    } else res.json(view(row.state, player, now));
  }),
);

router.post(
  "/rooms/:code/start",
  asyncHandler(async (req, res) => {
    res.json(
      await updateRoom(codeSchema.parse(req.params.code), (room, now) => {
        const player = member(room, req.get("X-Room-Token"));
        if (room.players[0] !== player)
          throw new AppError("host_only", "เจ้าของห้องเท่านั้นที่เริ่มเกมได้", 403);
        if (room.phase !== "lobby" || room.players.length < 2)
          throw conflict("ต้องมีผู้เล่นอย่างน้อย 2 คนและยังไม่เริ่มเกม");
        startRound(room, now);
        return view(room, player, now);
      }),
    );
  }),
);

router.post(
  "/rooms/:code/answer",
  asyncHandler(async (req, res) => {
    const input = z.object({ round: z.number().int().min(0).max(7), songId: id }).parse(req.body);
    res.json(
      await updateRoom(codeSchema.parse(req.params.code), (room, now) => {
        const player = member(room, req.get("X-Room-Token"));
        if (!answer(room, player, input.round, input.songId, now)) throw conflict("ส่งคำตอบรอบนี้ไม่ได้แล้ว");
        return view(room, player, now);
      }),
    );
  }),
);

router.post(
  "/rooms/:code/leave",
  asyncHandler(async (req, res) => {
    await updateRoom(codeSchema.parse(req.params.code), (room, _now, remove) => {
      const player = member(room, req.get("X-Room-Token"));
      if (room.phase !== "lobby") return;
      room.players = room.players.filter((item) => item !== player);
      if (!room.players.length) remove();
    });
    res.json({ ok: true });
  }),
);

export default router;
