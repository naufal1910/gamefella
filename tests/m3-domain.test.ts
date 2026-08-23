import { describe, expect, it } from "vitest";

import { PLAYABLE_LETTER_POOL } from "../src/domain/letters";
import { MvpGameService } from "../src/domain/service";
import {
  acceptCommand,
  actor,
  advanceCommand,
  assertFailureCode,
  createRoom,
  joinRoom,
  key,
  nextRoundCommand,
  revealCommand,
  reshuffleCommand,
  roomIdFromSuccess,
  startCommand,
  success,
  successState,
} from "./helpers";

describe("M3 domain authority contract", () => {
  it("gives every member the same authoritative selection and never duplicates a start", () => {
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
    const otherSnapshot = success(
      service.execute({
        type: "room.sync",
        actor: player,
        idempotencyKey: key("sync-player"),
        roomId,
        currentRoundNumber: 1,
        expectedVersion: null,
        payload: {},
      }),
    ).snapshot;
    expect(otherSnapshot).toEqual(started.snapshot);

    const replay = success(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
    );
    expect(replay.replayed).toBe(true);
    expect(service.getAuthoritativeRoomForTest(roomId)?.rounds).toHaveLength(1);
  });

  it("keeps a temporary rejection eligible in a later round while excluding accepted letters", () => {
    const host = actor("host");
    const player = actor("player");
    const service = new MvpGameService({
      playableLetterPool: PLAYABLE_LETTER_POOL.slice(0, 10),
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create", ["Buah", "Hewan"], 2);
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
    const rejectedLetter = started.snapshot.currentRound.candidateLetter;
    const reshuffled = successState(
      service.execute(
        reshuffleCommand(
          host,
          "reshuffle",
          roomId,
          started.snapshot.room.version,
          rejectedLetter,
        ),
      ),
      "letter_selection",
    );
    const acceptedLetter = reshuffled.snapshot.currentRound.candidateLetter;
    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          reshuffled.snapshot.room.version,
          acceptedLetter,
        ),
      ),
      "answering",
    );
    const revealed = successState(
      service.execute(
        revealCommand(host, "reveal", roomId, answering.snapshot.room.version),
      ),
      "reveal",
    );
    const secondCategory = successState(
      service.execute(
        advanceCommand(
          host,
          "advance-one",
          roomId,
          revealed.snapshot.room.version,
          0,
        ),
      ),
      "reveal",
    );
    const roundResult = successState(
      service.execute(
        advanceCommand(
          host,
          "advance-final",
          roomId,
          secondCategory.snapshot.room.version,
          1,
        ),
      ),
      "round_result",
    );
    const next = successState(
      service.execute(
        nextRoundCommand(
          host,
          "next-round",
          roomId,
          roundResult.snapshot.room.version,
          1,
        ),
      ),
      "letter_selection",
    );

    expect(next.snapshot.currentRound.candidateLetter).toBe(rejectedLetter);
    expect(next.snapshot.currentRound.candidateLetter).not.toBe(acceptedLetter);
    const round = service.getAuthoritativeRoomForTest(roomId)?.rounds[1];
    expect(round).toMatchObject({ selectionCycle: 0, rejectedLetters: [] });
  });

  it("keeps an exhausted selection retryable and unchanged", () => {
    const host = actor("host");
    const player = actor("player");
    const pool = PLAYABLE_LETTER_POOL.slice(0, 10);
    const service = new MvpGameService({
      playableLetterPool: pool,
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
    let current = successState(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
      "letter_selection",
    );
    for (let index = 0; index < pool.length - 1; index += 1) {
      current = successState(
        service.execute(
          reshuffleCommand(
            host,
            `reshuffle-${index}`,
            roomId,
            current.snapshot.room.version,
            current.snapshot.currentRound.candidateLetter,
          ),
        ),
        "letter_selection",
      );
    }
    const before = service.getAuthoritativeRoomForTest(roomId);
    const failure = service.execute(
      reshuffleCommand(
        host,
        "exhausted",
        roomId,
        current.snapshot.room.version,
        current.snapshot.currentRound.candidateLetter,
      ),
    );
    assertFailureCode(failure, "NO_ELIGIBLE_LETTER");
    expect(service.getAuthoritativeRoomForTest(roomId)).toEqual(before);
  });
});
