import { describe, expect, it } from "vitest";

import { MvpGameService } from "../src/domain/service";
import {
  actor,
  assertFailureCode,
  createRoomCommand,
  key,
  success,
} from "./helpers";

describe("M6 domain rate limits and retry behavior", () => {
  it("bounds create/join/game attempts without charging a durable retry", () => {
    const service = new MvpGameService({
      config: {
        rateLimits: {
          roomCreatesPerActorPerMinute: 2,
          joinAttemptsPerActorPerMinute: 2,
          gameCommandsPerActorPerMinute: 2,
          anonymousSessionsPerIpPerMinute: 2,
        },
      },
    });
    const host = actor("rate-host");

    const first = success(
      service.execute(createRoomCommand(host, "create-1", ["Buah", "Hewan"])),
    );
    success(
      service.execute(createRoomCommand(host, "create-2", ["Buah", "Hewan"])),
    );
    assertFailureCode(
      service.execute(createRoomCommand(host, "create-3", ["Buah", "Hewan"])),
      "RATE_LIMITED",
    );

    const replay = success(
      service.execute(createRoomCommand(host, "create-1", ["Buah", "Hewan"])),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.roomId).toBe(first.roomId);

    const joiner = actor("rate-joiner");
    for (const suffix of ["bad-1", "bad-2"]) {
      assertFailureCode(
        service.execute({
          type: "room.join",
          actor: joiner,
          idempotencyKey: key(suffix),
          roomId: null,
          currentRoundNumber: null,
          expectedVersion: null,
          payload: { roomCode: "ZZZZZZ", displayName: "Joiner" },
        }),
        "ROOM_NOT_FOUND",
      );
    }
    assertFailureCode(
      service.execute({
        type: "room.join",
        actor: joiner,
        idempotencyKey: key("bad-3"),
        roomId: null,
        currentRoundNumber: null,
        expectedVersion: null,
        payload: { roomCode: "ZZZZZZ", displayName: "Joiner" },
      }),
      "RATE_LIMITED",
    );
  });
});
