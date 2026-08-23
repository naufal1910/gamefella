import { describe, expect, it, vi } from "vitest";

import { asIdempotencyKey, asRoomId } from "../src/domain/types";
import {
  executeRoomCreate,
  executeRoomJoin,
  executeRoomStart,
} from "../src/features/room/commands";
import { parseRoomMutationResponse } from "../src/features/room/response";
import { clientSafeError } from "../src/domain/errors";
import {
  commandIdentityFor,
  isDefinitiveMutationResponse,
} from "../src/features/room/idempotency";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId = asRoomId("11111111-1111-4111-8111-111111111111");
const actor = { authUserId: "anonymous", sessionId: "session" };

const lobbyResponse = () => ({
  ok: true,
  kind: "snapshot",
  replayed: false,
  roomId,
  actorPlayerId: "22222222-2222-4222-8222-222222222222",
  snapshot: {
    room: {
      id: roomId,
      code: "ABCDEF",
      state: "lobby",
      version: 0,
      totalRounds: 3,
      currentRoundNumber: null,
    },
    state: "lobby",
    players: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        displayName: "Host",
        isHost: true,
        joinedOrder: 0,
        connectionStatus: "online",
        authUserId: "must-not-escape",
      },
    ],
    categories: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Buah",
        sortOrder: 0,
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Hewan",
        sortOrder: 1,
      },
    ],
    playerCount: 1,
    maxPlayers: 8,
  },
  providerDetail: "must-not-escape",
});

const rpcClient = (data: unknown, error: unknown | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

describe("M2 room command provider boundary", () => {
  it("retains command identity across ambiguity and rotates on payload changes", () => {
    const createKey = vi
      .fn<() => string>()
      .mockReturnValueOnce("key-1")
      .mockReturnValueOnce("key-2");
    const first = commandIdentityFor(null, "payload-a", createKey);
    expect(commandIdentityFor(first, "payload-a", createKey)).toBe(first);
    expect(commandIdentityFor(first, "payload-b", createKey)).toEqual({
      fingerprint: "payload-b",
      key: "key-2",
    });
    expect(
      isDefinitiveMutationResponse({
        ok: false,
        error: clientSafeError("SERVICE_UNAVAILABLE"),
      }),
    ).toBe(false);
    expect(
      isDefinitiveMutationResponse({
        ok: false,
        error: clientSafeError("INVALID_COMMAND"),
      }),
    ).toBe(true);
  });

  it("validates create input before calling the provider and applies defaults", async () => {
    const fake = rpcClient(lobbyResponse());
    const result = await executeRoomCreate(fake.client, {
      type: "room.create",
      actor,
      idempotencyKey: asIdempotencyKey("create"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { displayName: " Host " },
    });

    expect(result.ok).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith("room_create", {
      p_display_name: "Host",
      p_total_rounds: 3,
      p_categories: ["Buah", "Hewan", "Negara"],
      p_idempotency_key: "create",
    });

    const invalid = await executeRoomCreate(fake.client, {
      type: "room.create",
      actor,
      idempotencyKey: asIdempotencyKey("invalid"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { displayName: "Host", categories: ["Buah", "buah"] },
    });
    expect(invalid).toEqual({
      ok: false,
      error: clientSafeError("INVALID_CATEGORY"),
    });
    expect(fake.rpc).toHaveBeenCalledOnce();
  });

  it("normalizes join handles and maps server errors without provider details", async () => {
    const fake = rpcClient({
      ok: false,
      error: {
        code: "PLAYER_NAME_TAKEN",
        message: "database detail should be ignored",
        retryable: false,
      },
    });
    const result = await executeRoomJoin(fake.client, {
      type: "room.join",
      actor: { authUserId: "player", sessionId: "session" },
      idempotencyKey: asIdempotencyKey("join"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { roomCode: " abCdeF ", displayName: " Player " },
    });

    expect(result).toEqual({
      ok: false,
      error: clientSafeError("PLAYER_NAME_TAKEN"),
    });
    expect(fake.rpc).toHaveBeenCalledWith("room_join", {
      p_room_code: "ABCDEF",
      p_display_name: "Player",
      p_idempotency_key: "join",
    });
    expect(JSON.stringify(result)).not.toContain("database detail");
  });

  it("keeps lobby snapshots sanitized and leaves start as an explicit M3 seam", async () => {
    const parsed = parseRoomMutationResponse(lobbyResponse());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error("Expected a lobby result");
    }
    expect(parsed.actorPlayerId).toBe("22222222-2222-4222-8222-222222222222");
    expect(JSON.stringify(parsed.snapshot)).not.toContain("must-not-escape");

    const fake = rpcClient({
      ok: false,
      error: { code: "NOT_IMPLEMENTED" },
    });
    const result = await executeRoomStart(fake.client, {
      type: "game.start",
      actor,
      idempotencyKey: asIdempotencyKey("start"),
      roomId,
      currentRoundNumber: 0,
      expectedVersion: 0,
      payload: {},
    });
    expect(result).toEqual({
      ok: false,
      error: clientSafeError("NOT_IMPLEMENTED"),
    });
    expect(fake.rpc).toHaveBeenCalledWith("room_start", {
      target_room_id: String(roomId),
      expected_version: 0,
      p_idempotency_key: "start",
    });
  });
});
