import { describe, expect, it } from "vitest";

import { DomainError, toClientSafeError } from "../src/domain/errors.js";
import { MvpGameService } from "../src/domain/service.js";
import {
  acceptCommand,
  actor,
  assertFailureCode,
  createRoom,
  joinRoom,
  key,
  revealCommand,
  reshuffleCommand,
  roomIdFromSuccess,
  startCommand,
  successState,
} from "./helpers.js";

describe("authorization and trust-boundary contract", () => {
  it("requires host authorization for all host controls", () => {
    const host = actor("host");
    const player = actor("player");
    const service = new MvpGameService({
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const roomId = roomIdFromSuccess(created);
    const joined = joinRoom(
      service,
      player,
      "join",
      created.snapshot.room.code,
      "Player",
    );
    const started = successState(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
      "letter_selection",
    );

    assertFailureCode(
      service.execute(
        reshuffleCommand(
          player,
          "not-host-reshuffle",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "NOT_HOST",
    );
    assertFailureCode(
      service.execute(
        acceptCommand(
          player,
          "not-host-accept",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "NOT_HOST",
    );

    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "answering",
    );
    assertFailureCode(
      service.execute(
        revealCommand(
          player,
          "not-host-reveal",
          roomId,
          answering.snapshot.room.version,
        ),
      ),
      "NOT_HOST",
    );
  });

  it("scopes idempotency by actor and returns the same receipt on retry", () => {
    const host = actor("host");
    const other = actor("other");
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const first = createRoom(service, host, "same-key");
    const replay = createRoom(
      service,
      actor("host", "new-session"),
      "same-key",
    );
    expect(replay.replayed).toBe(true);
    expect(replay.receipt).toEqual(first.receipt);
    expect(service.roomCountForTest()).toBe(1);

    const differentActor = joinRoom(
      service,
      other,
      "same-key",
      first.snapshot.room.code,
      "Other",
    );
    expect(differentActor.roomId).toBe(first.roomId);

    const changedPayload = service.execute({
      ...{
        type: "room.create" as const,
        actor: host,
        idempotencyKey: key("same-key"),
        roomId: null,
        currentRoundNumber: null,
        expectedVersion: null,
        payload: {
          displayName: "Changed",
          totalRounds: 1,
          categories: ["Buah", "Hewan"],
        },
      },
    });
    assertFailureCode(changedPayload, "IDEMPOTENCY_KEY_REUSED");
  });

  it("returns provider-free client errors and never trusts client score/role data", () => {
    const unknown = toClientSafeError(new Error("database connection detail"));
    expect(unknown.code).toBe("SERVICE_UNAVAILABLE");
    expect(unknown.message).not.toContain("database");
    expect(unknown).not.toHaveProperty("cause");

    const roomError = new DomainError("NOT_HOST").toClientError();
    expect(roomError).toEqual({
      code: "NOT_HOST",
      message: "Hanya Pengelola permainan yang dapat melakukan tindakan itu.",
      retryable: false,
    });
  });

  it("keeps user text plain and never creates a client-authoritative role", () => {
    const host = actor("host");
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const created = createRoom(service, host, "create", [
      "<b>Buah</b>",
      "Hewan",
    ]);
    expect(created.snapshot.state).toBe("lobby");
    if (created.snapshot.state !== "lobby") {
      throw new Error("Expected lobby snapshot");
    }
    expect(created.snapshot.categories[0]?.name).toBe("<b>Buah</b>");
    expect(created.snapshot.players[0]?.isHost).toBe(true);
    expect(created.snapshot.players[0]).not.toHaveProperty("authUserId");
    expect(created.snapshot.players[0]).not.toHaveProperty("score");
  });
});
