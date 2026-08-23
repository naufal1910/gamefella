import { describe, expect, it } from "vitest";

import {
  DAY_MS,
  DEFAULT_OPERATIONAL_CONFIG,
  HOUR_MS,
  MINUTE_MS,
} from "../src/domain/config.js";
import { MvpGameService, sessionLostPath } from "../src/domain/service.js";
import {
  actor,
  assertFailureCode,
  createRoom,
  createRoomCommand,
  joinRoom,
  key,
  reconnectCommand,
  roomIdFromSuccess,
  success,
} from "./helpers.js";

describe("reconnect, session loss, and temporary-room lifecycle", () => {
  it("preserves membership/host through grace and refuses display-name reattachment", () => {
    let now = new Date("2025-01-01T00:00:00.000Z");
    const host = actor("host", "host-session");
    const other = actor("other", "other-session");
    const service = new MvpGameService({
      clock: () => new Date(now.getTime()),
      roomCodeRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const roomId = roomIdFromSuccess(created);
    const joined = joinRoom(
      service,
      other,
      "join",
      created.snapshot.room.code,
      "Other",
    );
    const beforeDisconnect = service.getAuthoritativeRoomForTest(roomId);
    const disconnected = service.disconnect(roomId, host, now);
    expect(disconnected.ok).toBe(true);
    const afterDisconnect = service.getAuthoritativeRoomForTest(roomId);
    expect(afterDisconnect?.hostPlayerId).toBe(beforeDisconnect?.hostPlayerId);
    expect(
      afterDisconnect?.players.find((player) => player.authUserId === "host")
        ?.isHost,
    ).toBe(true);
    expect(
      afterDisconnect?.players.find((player) => player.authUserId === "host")
        ?.connectionStatus,
    ).toBe("reconnecting");
    expect(
      new Date(
        afterDisconnect?.players.find((player) => player.authUserId === "host")
          ?.graceUntil ?? 0,
      ).getTime(),
    ).toBe(now.getTime() + DEFAULT_OPERATIONAL_CONFIG.reconnectGracePeriodMs);

    now = new Date(now.getTime() + MINUTE_MS);
    const restored = success(
      service.execute(
        reconnectCommand(
          actor("host", "new-browser-session"),
          "reconnect",
          roomId,
          null,
        ),
      ),
    );
    expect(restored.snapshot.state).toBe("lobby");
    expect(
      service
        .getAuthoritativeRoomForTest(roomId)
        ?.players.find((player) => player.authUserId === "host")
        ?.connectionStatus,
    ).toBe("online");
    expect(service.getAuthoritativeRoomForTest(roomId)?.hostPlayerId).toBe(
      beforeDisconnect?.hostPlayerId,
    );

    const lostIdentity = service.execute(
      reconnectCommand(
        actor("host-from-new-anonymous-id"),
        "lost",
        roomId,
        null,
      ),
    );
    assertFailureCode(lostIdentity, "SESSION_LOST");
    expect(sessionLostPath()).toEqual({
      kind: "session_lost",
      reason: "anonymous_identity_unavailable",
      reattachByDisplayName: false,
      nextActions: ["room.create", "room.join"],
    });
    expect(joined.snapshot.players).toHaveLength(2);
  });

  it("marks rooms expired at 24 hours, rejects mutations, then deletes after the daily buffer", () => {
    let now = new Date("2025-01-01T00:00:00.000Z");
    const host = actor("host");
    const service = new MvpGameService({
      clock: () => new Date(now.getTime()),
      roomCodeRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const roomId = roomIdFromSuccess(created);
    const roomBeforeExpiry = service.getAuthoritativeRoomForTest(roomId);
    const expiry = new Date(roomBeforeExpiry?.expiresAt ?? "");

    expect(service.config.roomExpiryMs).toBe(DAY_MS);
    expect(service.config.cleanupIntervalMs).toBe(DAY_MS);
    expect(service.config.cleanupSafetyBufferMs).toBe(HOUR_MS);
    expect(expiry.getTime()).toBe(now.getTime() + DAY_MS);

    now = new Date(expiry.getTime() - 1);
    expect(service.cleanupExpiredRooms(now)).toEqual({
      markedExpiredRoomIds: [],
      deletedRoomIds: [],
    });
    expect(service.lookupRoomByCode(created.snapshot.room.code)?.state).toBe(
      "lobby",
    );

    now = expiry;
    expect(service.cleanupExpiredRooms(now)).toEqual({
      markedExpiredRoomIds: [roomId],
      deletedRoomIds: [],
    });
    expect(service.lookupRoomByCode(created.snapshot.room.code)?.state).toBe(
      "expired",
    );

    const joinAfterExpiry = service.execute({
      type: "room.join",
      actor: actor("new-player"),
      idempotencyKey: key("join-after-expiry"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {
        roomCode: created.snapshot.room.code,
        displayName: "New Player",
      },
    });
    assertFailureCode(joinAfterExpiry, "ROOM_EXPIRED");

    now = new Date(expiry.getTime() + HOUR_MS - 1);
    expect(service.cleanupExpiredRooms(now)).toEqual({
      markedExpiredRoomIds: [],
      deletedRoomIds: [],
    });
    now = new Date(expiry.getTime() + HOUR_MS);
    expect(service.cleanupExpiredRooms(now)).toEqual({
      markedExpiredRoomIds: [],
      deletedRoomIds: [roomId],
    });
    expect(service.roomCountForTest()).toBe(0);
    expect(
      service.lookupRoomByCode(created.snapshot.room.code),
    ).toBeUndefined();
    expect(service.receiptRetainedForTest("host", "create")).toBe(true);
  });

  it("lazily marks elapsed rooms and rejects activity before cleanup runs", () => {
    let now = new Date("2025-01-01T00:00:00.000Z");
    const host = actor("host");
    const service = new MvpGameService({
      clock: () => new Date(now.getTime()),
      roomCodeRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const version = created.snapshot.room.version;
    now = new Date(now.getTime() + DAY_MS);

    const lateJoin = service.execute({
      type: "room.join",
      actor: actor("late-player"),
      idempotencyKey: key("late-join"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {
        roomCode: created.snapshot.room.code,
        displayName: "Late Player",
      },
    });
    assertFailureCode(lateJoin, "ROOM_EXPIRED");
    expect(service.getAuthoritativeRoomForTest(created.roomId)?.state).toBe(
      "expired",
    );

    const lateMutation = service.execute({
      type: "game.start",
      actor: host,
      idempotencyKey: key("late-start"),
      roomId: created.roomId,
      currentRoundNumber: 0,
      expectedVersion: version,
      payload: {},
    });
    assertFailureCode(lateMutation, "ROOM_EXPIRED");
    expect(service.receiptRetainedForTest("late-player", "late-join")).toBe(
      false,
    );
    expect(service.receiptRetainedForTest("host", "late-start")).toBe(false);
  });

  it("sync lazily marks elapsed rooms and returns the expired snapshot", () => {
    let now = new Date("2025-01-01T00:00:00.000Z");
    const host = actor("host");
    const service = new MvpGameService({
      clock: () => new Date(now.getTime()),
      roomCodeRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    now = new Date(now.getTime() + DAY_MS);

    const synced = success(
      service.execute({
        type: "room.sync",
        actor: host,
        idempotencyKey: key("expired-sync"),
        roomId: created.roomId,
        currentRoundNumber: null,
        expectedVersion: null,
        payload: {},
      }),
    );

    expect(synced.snapshot.state).toBe("expired");
    expect(synced.snapshot.room.version).toBe(
      created.snapshot.room.version + 1,
    );
    expect(service.getAuthoritativeRoomForTest(created.roomId)?.state).toBe(
      "expired",
    );
    expect(service.lookupRoomByCode(created.snapshot.room.code)?.state).toBe(
      "expired",
    );
  });

  it("moves expiry on meaningful room activity but not on a presence-only reconnect", () => {
    let now = new Date("2025-01-01T00:00:00.000Z");
    const host = actor("host");
    const service = new MvpGameService({
      clock: () => new Date(now.getTime()),
      roomCodeRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const initialExpiry = new Date(
      service.getAuthoritativeRoomForTest(created.roomId)?.expiresAt ?? "",
    );
    now = new Date(now.getTime() + HOUR_MS);
    const joined = joinRoom(
      service,
      actor("other"),
      "join",
      created.snapshot.room.code,
      "Other",
    );
    const afterJoin = new Date(
      service.getAuthoritativeRoomForTest(created.roomId)?.expiresAt ?? "",
    );
    expect(afterJoin.getTime()).toBe(now.getTime() + DAY_MS);
    expect(afterJoin.getTime()).toBeGreaterThan(initialExpiry.getTime());

    now = new Date(now.getTime() + MINUTE_MS);
    success(
      service.execute(
        reconnectCommand(host, "reconnect", created.roomId, null),
      ),
    );
    expect(
      new Date(
        service.getAuthoritativeRoomForTest(created.roomId)?.expiresAt ?? "",
      ).getTime(),
    ).toBe(afterJoin.getTime());
    expect(joined.snapshot.state).toBe("lobby");
  });
});
