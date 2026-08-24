import { describe, expect, it, vi } from "vitest";

import type {
  AdvanceRevealCommand,
  NextRoundCommand,
  RevealRoundCommand,
} from "../src/domain/commands";
import { asIdempotencyKey, asRoomId, type RoomId } from "../src/domain/types";
import {
  executeAdvanceReveal,
  executeNextRound,
  executeRevealRound,
} from "../src/features/room/commands";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId: RoomId = asRoomId("11111111-1111-4111-8111-111111111111");
const playerId = "33333333-3333-4333-8333-333333333333";
const categoryId = "22222222-2222-4222-8222-222222222222";
const actor = { authUserId: "anonymous", sessionId: "session" };

const snapshot = (
  state: "reveal" | "round_result" | "letter_selection" | "final_result",
) => ({
  room: {
    id: roomId,
    code: "ABCDEF",
    state,
    version: 5,
    totalRounds: 1,
    currentRoundNumber: state === "final_result" ? 1 : 1,
  },
  state,
  players: [
    {
      id: playerId,
      displayName: "Player",
      isHost: true,
      joinedOrder: 0,
      connectionStatus: "online",
      ...(state === "reveal" ? {} : {}),
    },
  ],
  ...(state === "reveal"
    ? {
        currentRound: { roundNumber: 1, acceptedLetter: "A" },
        currentRevealIndex: 0,
        currentCategory: {
          id: categoryId,
          name: "Buah",
          sortOrder: 0,
          index: 0,
        },
        groups: [],
        categoryScores: [{ playerId, score: 0 }],
      }
    : state === "round_result"
      ? {
          currentRound: { roundNumber: 1, acceptedLetter: "A" },
          roundScores: [{ playerId, displayName: "Player", score: 0 }],
          leaderboard: [
            {
              playerId,
              displayName: "Player",
              totalScore: 0,
              rank: 1,
              tied: false,
              label: "0",
            },
          ],
          currentRevealIndex: null,
        }
      : state === "letter_selection"
        ? {
            categories: [{ id: categoryId, name: "Buah", sortOrder: 0 }],
            currentRound: {
              roundNumber: 1,
              candidateLetter: "A",
              acceptedLetter: null,
              selectionCycle: 0,
              version: 0,
            },
            currentRevealIndex: null,
          }
        : {
            leaderboard: [
              {
                playerId,
                displayName: "Player",
                totalScore: 0,
                rank: 1,
                tied: false,
                label: "0",
              },
            ],
            currentRevealIndex: null,
          }),
});

const rpcClient = (data: unknown) => {
  const rpc = vi.fn(async () => ({ data, error: null }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

describe("M5 provider command adapters", () => {
  it("routes reveal, category advance, and next-round guards to server RPCs", async () => {
    const revealFake = rpcClient({
      ok: true,
      kind: "snapshot",
      replayed: false,
      roomId,
      actorPlayerId: playerId,
      snapshot: snapshot("reveal"),
    });
    const reveal: RevealRoundCommand = {
      type: "round.reveal",
      actor,
      idempotencyKey: asIdempotencyKey("reveal"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 4,
      payload: {},
    };
    expect((await executeRevealRound(revealFake.client, reveal)).ok).toBe(true);
    expect(revealFake.rpc).toHaveBeenCalledWith("round_reveal", {
      target_room_id: String(roomId),
      expected_version: 4,
      expected_round_number: 1,
      p_idempotency_key: "reveal",
    });

    const advanceFake = rpcClient({
      ok: true,
      kind: "snapshot",
      replayed: false,
      roomId,
      actorPlayerId: playerId,
      snapshot: snapshot("round_result"),
    });
    const advance: AdvanceRevealCommand = {
      type: "reveal.next_category",
      actor,
      idempotencyKey: asIdempotencyKey("advance"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 5,
      payload: { expectedRevealIndex: 0 },
    };
    expect((await executeAdvanceReveal(advanceFake.client, advance)).ok).toBe(
      true,
    );
    expect(advanceFake.rpc).toHaveBeenCalledWith("reveal_next_category", {
      target_room_id: String(roomId),
      expected_version: 5,
      expected_round_number: 1,
      expected_reveal_index: 0,
      p_idempotency_key: "advance",
    });

    const nextFake = rpcClient({
      ok: true,
      kind: "snapshot",
      replayed: false,
      roomId,
      actorPlayerId: playerId,
      snapshot: snapshot("final_result"),
    });
    const next: NextRoundCommand = {
      type: "round.next",
      actor,
      idempotencyKey: asIdempotencyKey("next"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 6,
      payload: {},
    };
    expect((await executeNextRound(nextFake.client, next)).ok).toBe(true);
    expect(nextFake.rpc).toHaveBeenCalledWith("round_next", {
      target_room_id: String(roomId),
      expected_version: 6,
      expected_round_number: 1,
      p_idempotency_key: "next",
    });
  });

  it("rejects a malformed reveal index before making an RPC call", async () => {
    const fake = rpcClient({});
    const result = await executeAdvanceReveal(fake.client, {
      type: "reveal.next_category",
      actor,
      idempotencyKey: asIdempotencyKey("invalid"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 1,
      payload: { expectedRevealIndex: -1 },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND" },
    });
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});
