import { describe, expect, it } from "vitest";

import { buildLeaderboard } from "../src/domain/leaderboard.js";
import { asPlayerId } from "../src/domain/types.js";

describe("leaderboard contract", () => {
  it("orders total score descending with stable join-order fallback", () => {
    const result = buildLeaderboard([
      {
        playerId: asPlayerId("p2"),
        displayName: "Second",
        joinedOrder: 1,
        totalScore: 100,
      },
      {
        playerId: asPlayerId("p1"),
        displayName: "First",
        joinedOrder: 0,
        totalScore: 100,
      },
      {
        playerId: asPlayerId("p3"),
        displayName: "Third",
        joinedOrder: 2,
        totalScore: 150,
      },
      {
        playerId: asPlayerId("p4"),
        displayName: "Fourth",
        joinedOrder: 3,
        totalScore: 50,
      },
    ]);

    expect(result.map((entry) => entry.playerId)).toEqual([
      asPlayerId("p3"),
      asPlayerId("p1"),
      asPlayerId("p2"),
      asPlayerId("p4"),
    ]);
    expect(result.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
  });

  it("labels equal scores as tied without changing deterministic order", () => {
    const result = buildLeaderboard([
      {
        playerId: asPlayerId("a"),
        displayName: "A",
        joinedOrder: 0,
        totalScore: 0,
      },
      {
        playerId: asPlayerId("b"),
        displayName: "B",
        joinedOrder: 1,
        totalScore: 0,
      },
    ]);

    expect(result.every((entry) => entry.tied)).toBe(true);
    expect(result.map((entry) => entry.label)).toEqual([
      "Tied — 0",
      "Tied — 0",
    ]);
  });
});
