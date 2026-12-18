import { describe, expect, it } from "vitest";
import { advance, answer, pointsForAnswer, startRound, view, type Room } from "./lava-room";

function room(): Room {
  return {
    artist: "Band",
    phase: "round",
    round: 0,
    startsAt: 100,
    deadline: 200,
    winner: null,
    songs: [1, 2, 3, 4].map((id) => ({
      id,
      title: `Song ${id}`,
      preview: `https://example.test/${id}`,
      artist: `Artist ${id}`,
      artworkUrl: `https://example.test/${id}.jpg`,
    })),
    players: ["a", "b"].map((id) => ({
      id,
      name: id,
      credential: `private-${id}`,
      alive: true,
      time: 0,
      solved: false,
    })),
  };
}

describe("lava room", () => {
  it("applies the selected difficulty to the shared clip, timer, and lava height", () => {
    const state = room();
    state.difficulty = "easy";
    startRound(state, 100);
    expect(view(state, state.players[0], 100)).toMatchObject({
      difficulty: "easy",
      clipSeconds: 16,
      deadline: 19100,
      nextLava: 1,
    });
    state.difficulty = "hard";
    startRound(state, 100);
    expect(view(state, state.players[0], 100)).toMatchObject({
      difficulty: "hard",
      clipSeconds: 9,
      deadline: 12100,
      nextLava: 2,
    });
  });
  it("awards more points for quick correct guesses", () => {
    expect([0, 1000, 5000, 11999].map(pointsForAnswer)).toEqual([10, 10, 5, 1]);
  });
  it("awards accumulated height exactly once and permits a player at the lava boundary", () => {
    const state = room();
    state.startsAt = 1000;
    state.deadline = 13000;
    state.players[1].score = 1;
    expect(answer(state, state.players[0], 0, 1, 2000)).toBe(true);
    expect(answer(state, state.players[0], 0, 1, 2001)).toBe(false);
    expect(view(state, state.players[0], 2001).roundPoints).toBe(10);
    expect(state.players[0].score).toBe(10);
    advance(state, 13000);
    expect(state.players.every((player) => player.alive)).toBe(true);
    expect(view(state, state.players[0], 13000)).toMatchObject({ lava: 1, nextLava: 4 });
  });
  it("keeps a player alive with accumulated height even after a missed answer", () => {
    const state = room();
    state.round = 1;
    state.players[0].score = 5;
    state.players[1].score = 3;
    advance(state, 200);
    expect(view(state, state.players[0], 200)).toMatchObject({ lava: 4, winner: "a" });
    expect(state.players.map((player) => player.alive)).toEqual([true, false]);
  });
  it("ranks players by accumulated points and shows the next lava height", () => {
    const state = room();
    state.players[1].score = 12;
    const snapshot = view(state, state.players[0], 150);
    expect(snapshot.players.map((player) => player.id)).toEqual(["b", "a"]);
    expect(snapshot).toMatchObject({ lava: 0, nextLava: 1 });
  });
  it("shares a clock and clip without publishing the answer or another player's progress", () => {
    const state = room();
    expect(answer(state, state.players[0], 0, 1, 99)).toBe(false);
    expect(answer(state, state.players[0], 0, 1, 150)).toBe(true);
    const other = view(state, state.players[1], 150);
    expect(other).toMatchObject({
      startsAt: 100,
      deadline: 200,
      clip: state.songs[0].preview,
      solution: null,
      solutionArtist: null,
      solutionArtworkUrl: null,
      solved: false,
    });
    expect(JSON.stringify(other)).not.toContain("private-");
    expect(other.players[0]).not.toHaveProperty("solved");
    expect(other.roundResults).toEqual([]);
  });

  it("ends a round as soon as every active player answers and publishes speed-ranked results", () => {
    const state = room();
    state.players.push({
      id: "c",
      name: "c",
      credential: "private-c",
      alive: true,
      time: 0,
      solved: false,
    });
    startRound(state, 0);
    state.startsAt = 0;
    state.deadline = 12000;
    expect(answer(state, state.players[0], 0, state.songs[0].id, 900)).toBe(true);
    expect(answer(state, state.players[1], 0, state.songs[1].id, 400)).toBe(true);
    expect(state.phase).toBe("round");
    expect(answer(state, state.players[2], 0, state.songs[0].id, 1300)).toBe(true);
    expect(state).toMatchObject({ phase: "reveal", deadline: 8300 });
    expect(view(state, state.players[0], 1300).roundResults).toEqual([
      expect.objectContaining({ id: "a", correct: true, answerMs: 900, points: 10, alive: true }),
      expect.objectContaining({ id: "c", correct: true, answerMs: 1300, points: 10, alive: true }),
      expect.objectContaining({ id: "b", correct: false, answerMs: 400, points: 0, alive: false }),
    ]);
  });

  it("eliminates players at the deadline and declares the last survivor", () => {
    const state = room();
    expect(answer(state, state.players[0], 1, 1, 150)).toBe(false);
    expect(answer(state, state.players[0], 0, 2, 150)).toBe(true);
    expect(answer(state, state.players[0], 0, 1, 151)).toBe(false);
    expect(answer(state, state.players[1], 0, 1, 182)).toBe(true);
    expect(answer(state, state.players[0], 0, 1, 200)).toBe(false);
    advance(state, 200);
    expect(view(state, state.players[1], 200)).toMatchObject({
      phase: "finished",
      winner: "b",
      solution: "Song 1",
    });
    expect(state.players.map((player) => player.alive)).toEqual([false, true]);
  });

  it("keeps every original player in timeout results for legacy rooms without a participant snapshot", () => {
    const state = room();
    for (let index = 2; index < 8; index++) {
      state.players.push({
        id: `player-${index}`,
        name: `player-${index}`,
        credential: `private-${index}`,
        alive: true,
        time: 0,
        solved: false,
      });
    }
    state.players[0].score = 1;
    advance(state, state.deadline);
    const results = view(state, state.players[0], state.deadline).roundResults;
    expect(results).toHaveLength(8);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "a", answerMs: null, correct: false, alive: true }),
        expect.objectContaining({ id: "player-7", answerMs: null, correct: false, alive: false }),
      ]),
    );
  });

  it("uses points then total correct answer time if several players survive the full playlist", () => {
    const state = room();
    state.round = 3;
    state.players.forEach((player) => {
      player.score = 25;
    });
    answer(state, state.players[0], 3, 4, 175);
    answer(state, state.players[1], 3, 4, 150);
    advance(state, 200);
    expect(state.winner).toBe("b");
  });

  it("reveals the round, then advances with a fresh countdown for survivors", () => {
    const state = room();
    for (const player of state.players) answer(state, player, 0, 1, 150);
    advance(state, 200);
    expect(state.phase).toBe("reveal");
    expect(view(state, state.players[0], 200)).toMatchObject({
      solution: "Song 1",
      solutionArtist: "Artist 1",
      solutionArtworkUrl: "https://example.test/1.jpg",
    });
    advance(state, 7200);
    expect(state).toMatchObject({ phase: "round", round: 1, startsAt: 10200, deadline: 22200 });
    expect(state.players.every((player) => player.alive && !player.solved)).toBe(true);
  });
});
