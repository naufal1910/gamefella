import { describe, expect, it, vi } from "vitest";

import type {
  AcceptLetterCommand,
  ReshuffleLetterCommand,
  StartGameCommand,
} from "../src/domain/commands";
import { asIdempotencyKey, asRoomId } from "../src/domain/types";
import {
  executeLetterAccept,
  executeLetterReshuffle,
  executeRoomStart,
} from "../src/features/room/commands";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId = asRoomId("11111111-1111-4111-8111-111111111111");
const actor = { authUserId: "anonymous", sessionId: "session" };

const selectionResponse = () => ({
  ok: true,
  kind: "snapshot",
  replayed: false,
  roomId,
  actorPlayerId: "22222222-2222-4222-8222-222222222222",
  snapshot: {
    room: {
      id: roomId,
      code: "ABCDEF",
      state: "letter_selection",
      version: 2,
      totalRounds: 3,
      currentRoundNumber: 1,
    },
    state: "letter_selection",
    players: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        displayName: "Host",
        isHost: true,
        joinedOrder: 0,
        connectionStatus: "online",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        displayName: "Player",
        isHost: false,
        joinedOrder: 1,
        connectionStatus: "online",
      },
    ],
    categories: [
      {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Buah",
        sortOrder: 0,
      },
      {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Hewan",
        sortOrder: 1,
      },
    ],
    currentRound: {
      roundNumber: 1,
      candidateLetter: "A",
      acceptedLetter: null,
      selectionCycle: 0,
      version: 0,
    },
    currentRevealIndex: null,
  },
});

const answeringResponse = () => ({
  ...selectionResponse(),
  snapshot: {
    ...selectionResponse().snapshot,
    room: { ...selectionResponse().snapshot.room, state: "answering" },
    state: "answering",
    players: selectionResponse().snapshot.players.map((player) => ({
      ...player,
      hasSubmitted: false,
    })),
    currentRound: { roundNumber: 1, acceptedLetter: "A" },
    ownSubmission: {
      status: "draft",
      answers: [
        {
          categoryId: "44444444-4444-4444-8444-444444444444",
          rawValue: "",
          normalizedValue: "",
        },
      ],
    },
  },
});

const rpcClient = (data: unknown, error: unknown | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

describe("M3 provider command adapters", () => {
  it("passes start through the server boundary and parses the authoritative selection", async () => {
    const fake = rpcClient(selectionResponse());
    const command: StartGameCommand = {
      type: "game.start",
      actor,
      idempotencyKey: asIdempotencyKey("start"),
      roomId,
      currentRoundNumber: 0,
      expectedVersion: 1,
      payload: {},
    };

    const result = await executeRoomStart(fake.client, command);

    expect(result.ok).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith("room_start", {
      target_room_id: String(roomId),
      expected_version: 1,
      p_idempotency_key: "start",
    });
  });

  it("keeps reshuffle and accept as distinct versioned RPC commands", async () => {
    const reshuffle = rpcClient(selectionResponse());
    const reshuffleCommand: ReshuffleLetterCommand = {
      type: "letter.reshuffle",
      actor,
      idempotencyKey: asIdempotencyKey("reshuffle"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 2,
      payload: { expectedCandidateLetter: "A" },
    };
    const reshuffleResult = await executeLetterReshuffle(
      reshuffle.client,
      reshuffleCommand,
    );
    expect(reshuffleResult.ok).toBe(true);
    expect(reshuffle.rpc).toHaveBeenCalledWith("letter_reshuffle", {
      target_room_id: String(roomId),
      expected_version: 2,
      expected_candidate_letter: "A",
      expected_round_number: 1,
      p_idempotency_key: "reshuffle",
    });

    const accept = rpcClient(answeringResponse());
    const acceptCommand: AcceptLetterCommand = {
      type: "letter.accept",
      actor,
      idempotencyKey: asIdempotencyKey("accept"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 2,
      payload: { expectedCandidateLetter: "A" },
    };
    const acceptResult = await executeLetterAccept(
      accept.client,
      acceptCommand,
    );
    expect(acceptResult.ok).toBe(true);
    expect(accept.rpc).toHaveBeenCalledWith("letter_accept", {
      target_room_id: String(roomId),
      expected_version: 2,
      expected_candidate_letter: "A",
      expected_round_number: 1,
      p_idempotency_key: "accept",
    });
  });

  it("rejects malformed scoped commands before contacting Supabase", async () => {
    const fake = rpcClient(selectionResponse());
    const result = await executeLetterReshuffle(fake.client, {
      type: "letter.reshuffle",
      actor,
      idempotencyKey: asIdempotencyKey("bad"),
      roomId: asRoomId("not-a-uuid"),
      currentRoundNumber: 1,
      expectedVersion: 0,
      payload: { expectedCandidateLetter: "A" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND" },
    });
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});
