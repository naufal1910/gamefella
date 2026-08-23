import { describe, expect, it } from "vitest";

import {
  DEFAULT_CATEGORIES,
  DEFAULT_ROUNDS,
  MAX_PLAYERS,
} from "../src/domain/config";
import { MvpGameService } from "../src/domain/service";
import {
  actor,
  assertFailureCode,
  key,
  createRoom,
  joinRoom,
  roomIdFromSuccess,
  startCommand,
  success,
} from "./helpers";

describe("M2 room and lobby command contract", () => {
  it("applies the approved creation defaults and preserves configured order", () => {
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const created = success(
      service.execute({
        type: "room.create",
        actor: actor("host"),
        idempotencyKey: key("defaults"),
        roomId: null,
        currentRoundNumber: null,
        expectedVersion: null,
        payload: { displayName: " Host " },
      }),
    );

    expect(created.snapshot.state).toBe("lobby");
    expect(created.snapshot.room.totalRounds).toBe(DEFAULT_ROUNDS);
    if (created.snapshot.state !== "lobby") {
      throw new Error("Expected a lobby snapshot");
    }
    expect(
      created.snapshot.categories.map((category) => category.name),
    ).toEqual(DEFAULT_CATEGORIES);
    expect(created.snapshot.players[0]).toMatchObject({
      displayName: "Host",
      isHost: true,
    });
    expect(created.snapshot.playerCount).toBe(1);
    expect(created.snapshot.maxPlayers).toBe(MAX_PLAYERS);
  });

  it.each([
    ["rounds below minimum", { totalRounds: 0 }, "INVALID_ROUND_COUNT"],
    ["rounds above maximum", { totalRounds: 11 }, "INVALID_ROUND_COUNT"],
    ["one category", { categories: ["Buah"] }, "INVALID_CATEGORY"],
    [
      "nine categories",
      { categories: Array.from({ length: 9 }, (_, i) => `C${i}`) },
      "INVALID_CATEGORY",
    ],
    ["empty category", { categories: ["", "Hewan"] }, "INVALID_CATEGORY"],
    [
      "long category",
      { categories: ["x".repeat(31), "Hewan"] },
      "INVALID_CATEGORY",
    ],
    [
      "duplicate category",
      { categories: [" Buah ", "buah"] },
      "INVALID_CATEGORY",
    ],
  ])("rejects %s without creating a room", (_label, payload, code) => {
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const outcome = service.execute({
      type: "room.create",
      actor: actor("host"),
      idempotencyKey: key(`invalid-${String(_label)}`),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { displayName: "Host", ...payload },
    });

    assertFailureCode(outcome, code);
    expect(service.roomCountForTest()).toBe(0);
  });

  it("trims and normalizes player names, allows player eight, and rejects player nine", () => {
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const host = actor("host");
    const created = createRoom(service, host, "create", ["Buah", "Hewan"]);
    const code = created.snapshot.room.code;

    const duplicateName = service.execute({
      type: "room.join",
      actor: actor("duplicate"),
      idempotencyKey: key("duplicate-name"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { roomCode: code, displayName: " host " },
    });
    assertFailureCode(duplicateName, "PLAYER_NAME_TAKEN");

    for (let index = 2; index <= MAX_PLAYERS; index += 1) {
      const joined = joinRoom(
        service,
        actor(`player-${index}`),
        `join-${index}`,
        code.toLowerCase(),
        ` Player ${index} `,
      );
      expect(joined.snapshot.state).toBe("lobby");
      if (joined.snapshot.state === "lobby") {
        expect(joined.snapshot.playerCount).toBe(index);
      }
    }

    const ninth = service.execute({
      type: "room.join",
      actor: actor("player-9"),
      idempotencyKey: key("join-9"),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: { roomCode: code, displayName: "Player 9" },
    });
    assertFailureCode(ninth, "ROOM_FULL");

    expect(
      service.getAuthoritativeRoomForTest(roomIdFromSuccess(created))?.players,
    ).toHaveLength(MAX_PLAYERS);
  });

  it("keeps creation retries idempotent and leaves the lobby for the M3 start seam", () => {
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const host = actor("host");
    const first = createRoom(service, host, "same-key");
    const replay = createRoom(
      service,
      actor("host", "new-session"),
      "same-key",
    );
    expect(replay.replayed).toBe(true);
    expect(service.roomCountForTest()).toBe(1);

    const roomId = roomIdFromSuccess(first);
    const before = service.getAuthoritativeRoomForTest(roomId);
    const noPlayerStart = service.execute(
      startCommand(host, "start-too-early", roomId, before?.version ?? 0),
    );
    assertFailureCode(noPlayerStart, "MIN_PLAYERS_REQUIRED");
    expect(service.getAuthoritativeRoomForTest(roomId)?.state).toBe("lobby");
  });
});
