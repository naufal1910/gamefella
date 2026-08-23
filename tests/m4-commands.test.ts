import { describe, expect, it, vi } from "vitest";

import type {
  SubmitAnswerCommand,
  UpdateDraftCommand,
} from "../src/domain/commands";
import { asIdempotencyKey, asRoomId, type RoomId } from "../src/domain/types";
import {
  executeAnswerSubmit,
  executeAnswerUpdateDraft,
} from "../src/features/room/commands";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId: RoomId = asRoomId("11111111-1111-4111-8111-111111111111");
const categoryId = "22222222-2222-4222-8222-222222222222";
const playerId = "33333333-3333-4333-8333-333333333333";
const actor = { authUserId: "anonymous", sessionId: "session" };

const answeringResponse = () => ({
  ok: true,
  kind: "snapshot",
  replayed: false,
  roomId,
  actorPlayerId: playerId,
  snapshot: {
    room: {
      id: roomId,
      code: "ABCDEF",
      state: "answering",
      version: 4,
      totalRounds: 1,
      currentRoundNumber: 1,
    },
    state: "answering",
    players: [
      {
        id: playerId,
        displayName: "Player",
        isHost: true,
        joinedOrder: 0,
        connectionStatus: "online",
        hasSubmitted: false,
      },
    ],
    categories: [{ id: categoryId, name: "Buah", sortOrder: 0 }],
    currentRound: { roundNumber: 1, acceptedLetter: "A" },
    ownSubmission: {
      status: "draft",
      answers: [{ categoryId, rawValue: "", normalizedValue: "" }],
    },
    currentRevealIndex: null,
  },
});

const rpcClient = (data: unknown, error: unknown | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

describe("M4 provider answer command adapters", () => {
  it("sends only the owner draft map and optimistic guards to the draft RPC", async () => {
    const fake = rpcClient(answeringResponse());
    const command: UpdateDraftCommand = {
      type: "answer.update_draft",
      actor,
      idempotencyKey: asIdempotencyKey("draft"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 3,
      payload: { answers: { [categoryId]: "  Apel  " } },
    };

    const result = await executeAnswerUpdateDraft(fake.client, command);

    expect(result.ok).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith("answer_update_draft", {
      target_room_id: String(roomId),
      expected_version: 3,
      expected_round_number: 1,
      p_answers: { [categoryId]: "  Apel  " },
      p_idempotency_key: "draft",
    });
  });

  it("freezes through the submit RPC and does not accept malformed category keys", async () => {
    const fake = rpcClient(answeringResponse());
    const command: SubmitAnswerCommand = {
      type: "answer.submit",
      actor,
      idempotencyKey: asIdempotencyKey("submit"),
      roomId,
      currentRoundNumber: 1,
      expectedVersion: 4,
      payload: {},
    };
    const result = await executeAnswerSubmit(fake.client, command);
    expect(result.ok).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith("answer_submit", {
      target_room_id: String(roomId),
      expected_version: 4,
      expected_round_number: 1,
      p_idempotency_key: "submit",
    });

    const malformed = await executeAnswerUpdateDraft(fake.client, {
      ...command,
      type: "answer.update_draft",
      idempotencyKey: asIdempotencyKey("bad-draft"),
      payload: { answers: { "not-a-category": "value" } },
    });
    expect(malformed).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND" },
    });
    expect(fake.rpc).toHaveBeenCalledTimes(1);
  });
});
