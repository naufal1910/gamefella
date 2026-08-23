import { describe, expect, it, vi } from "vitest";

import { asIdempotencyKey, asRoomId } from "../src/domain/types";
import {
  executeRoomSync,
  type RoomSyncCommand,
} from "../src/features/room/sync";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId = asRoomId("11111111-1111-4111-8111-111111111111");

const command = (): RoomSyncCommand => ({
  type: "room.sync",
  actor: { authUserId: "anonymous-user", sessionId: "anonymous-session" },
  idempotencyKey: asIdempotencyKey("sync-1"),
  roomId,
  currentRoundNumber: null,
});

const rpcClient = (data: unknown, error: unknown | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

describe("typed room.sync seam", () => {
  it("returns a sanitized not-found result without exposing provider data", async () => {
    const fake = rpcClient({
      kind: "not_found",
      rawAnswer: "should not escape",
    });
    const result = await executeRoomSync(fake.client, command());

    expect(result).toEqual({ ok: true, kind: "not_found", snapshot: null });
    expect(JSON.stringify(result)).not.toContain("should not escape");
  });

  it("keeps only the state-safe fields from a provider snapshot", async () => {
    const fake = rpcClient({
      kind: "snapshot",
      snapshot: {
        room: {
          id: roomId,
          code: "ABCDEF",
          state: "answering",
          version: 3,
          totalRounds: 1,
          currentRoundNumber: 1,
          answerDump: "future answer",
        },
        state: "answering",
        players: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            displayName: "Other",
            isHost: false,
            joinedOrder: 1,
            connectionStatus: "online",
            hasSubmitted: false,
            rawValue: "other answer",
          },
        ],
        categories: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            name: "Buah",
            sortOrder: 0,
          },
        ],
        currentRound: { roundNumber: 1, acceptedLetter: "A" },
        ownSubmission: {
          status: "draft",
          answers: [
            {
              categoryId: "33333333-3333-4333-8333-333333333333",
              rawValue: "own answer",
              normalizedValue: "own answer",
              score: 100,
            },
          ],
        },
        currentRevealIndex: null,
        providerError: "database detail",
      },
    });

    const result = await executeRoomSync(fake.client, command());
    expect(result.ok).toBe(true);
    if (!result.ok || result.kind !== "snapshot") {
      throw new Error("Expected a sanitized snapshot");
    }
    expect(result.snapshot.state).toBe("answering");
    if (result.snapshot.state !== "answering") {
      throw new Error("Expected answering snapshot");
    }
    expect(result.snapshot.players[0]).not.toHaveProperty("rawValue");
    expect(result.snapshot).not.toHaveProperty("providerError");
    expect(result.snapshot.ownSubmission.answers[0]?.rawValue).toBe(
      "own answer",
    );
    expect(JSON.stringify(result.snapshot)).not.toContain("other answer");
    expect(JSON.stringify(result.snapshot)).not.toContain("database detail");
  });

  it("maps provider failures to a stable error and validates the room identity", async () => {
    const failing = rpcClient(null, { message: "database connection detail" });
    const result = await executeRoomSync(failing.client, command());
    expect(result).toEqual({
      ok: false,
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "The game service is temporarily unavailable. Try again.",
        retryable: true,
      },
    });
    expect(JSON.stringify(result)).not.toContain("database connection detail");

    const invalid = await executeRoomSync(failing.client, {
      ...command(),
      roomId: asRoomId("not-a-uuid"),
    });
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND" },
    });
    expect(failing.rpc).toHaveBeenCalledOnce();
  });
});
