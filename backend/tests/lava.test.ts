import path from "node:path";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { migrate } from "../scripts/migrate";
import { hasTestDatabase, resetTestDatabase, testDatabaseUrl, testPool } from "../src/test-db";

it.skipIf(!hasTestDatabase())("runs a private invite match with eight seats and one survivor", async () => {
  const pool = testPool();
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
  vi.stubEnv("FRONTEND_URL", "http://localhost:3000");
  vi.stubEnv("JWT_SECRET", "lava-fixture-access-1234567890123456");
  vi.stubEnv("JWT_REFRESH_SECRET", "lava-fixture-refresh-1234567890123456");
  const { db } = await import("../src/config/db");
  try {
    await resetTestDatabase(pool);
    await migrate(pool, path.resolve(__dirname, "../migrations"));
    await pool.query(`INSERT INTO artists(name) VALUES ('Test band'), ('Other band');
      INSERT INTO songs(id,title,artist_id,category) VALUES
      (1,'First',1,'rock'), (2,'Second',1,'rock'), (3,'Third',1,'rock'), (4,'Fourth',1,'rock'), (3000000000,'Other',2,'rock');
      INSERT INTO song_previews(song_id,preview_url,artwork_url)
      SELECT id,'https://example.test/' || id,'https://example.test/cover-' || id || '.jpg' FROM songs;`);
    const { createApp } = await import("../src/app");
    const client = request(createApp({ mailer: { send: async () => {} } }));
    const root = "/api/lava/rooms";
    const { body: host } = await client.post(root).send({ name: "Host" }).expect(201);
    const room = `${root}/${host.code}`;
    await client.get(room).expect(403);
    const joins = await Promise.all(
      Array.from({ length: 8 }, (_, i) => client.post(`${room}/join`).send({ name: `Friend ${i}` })),
    );
    expect(joins.filter((join) => join.status === 200)).toHaveLength(7);
    expect(joins.filter((join) => join.status === 409)).toHaveLength(1);
    const friend = joins.find((join) => join.status === 200)!.body;
    const kicked = joins.filter((join) => join.status === 200)[1]!.body;
    await client
      .post(`${room}/settings`)
      .set("X-Room-Token", friend.token)
      .send({ totalRounds: 6 })
      .expect(403);
    await client.post(`${room}/settings`).set("X-Room-Token", host.token).send({ maxPlayers: 2 }).expect(409);
    expect(
      (
        await client
          .post(`${room}/settings`)
          .set("X-Room-Token", host.token)
          .send({ totalRounds: 6, maxPlayers: 8 })
          .expect(200)
      ).body,
    ).toMatchObject({ configuredTotalRounds: 6, maxPlayers: 8 });
    await client
      .post(`${room}/kick`)
      .set("X-Room-Token", friend.token)
      .send({ playerId: kicked.room.you })
      .expect(403);
    expect(
      (
        await client
          .post(`${room}/kick`)
          .set("X-Room-Token", host.token)
          .send({ playerId: kicked.room.you })
          .expect(200)
      ).body.players,
    ).toHaveLength(7);
    await client.get(room).set("X-Room-Token", kicked.token).expect(403);
    await client
      .post(`${room}/difficulty`)
      .set("X-Room-Token", friend.token)
      .send({ difficulty: "easy" })
      .expect(403);
    expect(
      (
        await client
          .post(`${room}/difficulty`)
          .set("X-Room-Token", host.token)
          .send({ difficulty: "hard" })
          .expect(200)
      ).body.difficulty,
    ).toBe("hard");
    await client.post(`${room}/start`).set("X-Room-Token", friend.token).expect(403);
    const { body: started } = await client.post(`${room}/start`).set("X-Room-Token", host.token).expect(200);
    expect(started.clipSeconds).toBe(9);
    expect(started.deadline - started.startsAt).toBe(9000);
    expect(started.nextLava).toBe(2);
    await client
      .post(`${room}/difficulty`)
      .set("X-Room-Token", host.token)
      .send({ difficulty: "easy" })
      .expect(409);
    expect(started.players).toHaveLength(7);
    expect(started).toMatchObject({ configuredTotalRounds: 6, maxPlayers: 8 });
    expect(started.choices).toHaveLength(4);
    expect(started.solution).toBeNull();
    expect(started.solutionArtist).toBeNull();
    expect(started.solutionArtworkUrl).toBeNull();
    expect(JSON.stringify(started)).not.toContain(friend.token);
    await client.post(`${room}/join`).send({ name: "Late" }).expect(409);
    const {
      rows: [stored],
    } = await pool.query("SELECT state FROM private.lava_rooms WHERE code=$1", [host.code]);
    const songId = stored.state.songs[0].id;
    expect(
      stored.state.songs.map((item: { id: number }) => item.id).sort((a: number, b: number) => a - b),
    ).toEqual([1, 2, 3, 4, 3000000000]);
    const guess = () =>
      client.post(`${room}/answer`).set("X-Room-Token", host.token).send({ round: 0, songId });
    await guess().expect(409);
    await pool.query(
      "UPDATE private.lava_rooms SET state=jsonb_set(state,'{startsAt}',to_jsonb($2::bigint)) WHERE code=$1",
      [host.code, Date.now() - 100],
    );
    expect((await guess().expect(200)).body.solved).toBe(true);
    await guess().expect(409);
    await pool.query(
      "UPDATE private.lava_rooms SET state=jsonb_set(state,'{deadline}',to_jsonb($2::bigint)) WHERE code=$1",
      [host.code, Date.now() - 100],
    );
    const { body: finished } = await client.get(room).set("X-Room-Token", friend.token).expect(200);
    expect(finished).toMatchObject({
      phase: "finished",
      winner: started.you,
      solution: stored.state.songs[0].title,
    });
    expect(finished.players.filter((player: { alive: boolean }) => player.alive)).toHaveLength(1);
    expect(finished).toMatchObject({
      solutionArtist: stored.state.songs[0].id === 3000000000 ? "Other band" : "Test band",
      solutionArtworkUrl: `https://example.test/cover-${stored.state.songs[0].id}.jpg`,
    });
    await client.post(`${room}/leave`).set("X-Room-Token", friend.token).expect(200);
    await client.get(room).set("X-Room-Token", friend.token).expect(403);
    const { body: restarted } = await client
      .post(`${room}/restart`)
      .set("X-Room-Token", host.token)
      .send({})
      .expect(200);
    expect(restarted).toMatchObject({ phase: "lobby", round: 0, winner: null, configuredTotalRounds: 6 });
    expect(restarted.players).toHaveLength(6);
    expect(
      restarted.players.every(
        (player: { score: number; alive: boolean }) => player.score === 0 && player.alive,
      ),
    ).toBe(true);
    expect(restarted.matchId).toEqual(expect.any(String));
    const starts = await Promise.all([
      client.post(`${room}/start`).set("X-Room-Token", host.token),
      client.post(`${room}/start`).set("X-Room-Token", host.token),
    ]);
    expect(starts.filter((start) => start.status === 200)).toHaveLength(1);
    expect(starts.filter((start) => start.status === 409)).toHaveLength(1);
  } finally {
    await db.end();
    await pool.end();
    vi.unstubAllEnvs();
  }
});
