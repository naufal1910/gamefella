import { describe, expect, it, vi } from "vitest";

import type { ReconnectSessionCommand } from "../src/domain/commands";
import { asIdempotencyKey, asRoomId } from "../src/domain/types";
import { executeReconnectSession } from "../src/features/room/commands";
import type { ServerSupabaseClient } from "../src/lib/supabase/server";

const roomId = asRoomId("11111111-1111-4111-8111-111111111111");
const playerId = "22222222-2222-4222-8222-222222222222";
const actor = { authUserId: "anonymous", sessionId: "session" };

const rpcClient = (data: unknown, error: unknown | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }));
  return {
    client: { rpc } as unknown as Pick<ServerSupabaseClient, "rpc">,
    rpc,
  };
};

const lobbyResult = {
  ok: true,
  kind: "snapshot",
  replayed: false,
  roomId,
  actorPlayerId: playerId,
  snapshot: {
    room: {
      id: roomId,
      code: "ABCDEF",
      state: "lobby",
      version: 4,
      totalRounds: 1,
      currentRoundNumber: null,
    },
    state: "lobby",
    players: [
      {
        id: playerId,
        displayName: "Player",
        isHost: true,
        joinedOrder: 0,
        connectionStatus: "online",
      },
    ],
    playerCount: 1,
    maxPlayers: 8,
    categories: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Buah",
        sortOrder: 0,
      },
    ],
  },
};

describe("M6 reconnect command adapter", () => {
  it("uses the authenticated reconnect RPC and accepts every restored state", async () => {
    const fake = rpcClient(lobbyResult);
    const command: ReconnectSessionCommand = {
      type: "session.reconnect",
      actor,
      idempotencyKey: asIdempotencyKey("reconnect"),
      roomId,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {},
    };

    const result = await executeReconnectSession(fake.client, command);
    expect(result).toMatchObject({ ok: true, snapshot: { state: "lobby" } });
    expect(fake.rpc).toHaveBeenCalledWith("room_reconnect", {
      target_room_id: String(roomId),
      p_idempotency_key: "reconnect",
    });
  });

  it("maps provider details to SERVICE_UNAVAILABLE", async () => {
    const fake = rpcClient(null, { message: "database token detail" });
    const result = await executeReconnectSession(fake.client, {
      type: "session.reconnect",
      actor,
      idempotencyKey: asIdempotencyKey("unavailable"),
      roomId,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {},
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });
    expect(JSON.stringify(result)).not.toContain("database token detail");
  });
});
