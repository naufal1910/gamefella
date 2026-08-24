import { describe, expect, it } from "vitest";

import { PLAYABLE_LETTER_POOL } from "../src/domain/letters.js";
import { MvpGameService } from "../src/domain/service.js";
import {
  acceptCommand,
  actor,
  advanceCommand,
  assertFailureCode,
  createRoom,
  draftCommand,
  joinRoom,
  key,
  nextRoundCommand,
  reconnectCommand,
  revealCommand,
  reshuffleCommand,
  roomIdFromSuccess,
  startCommand,
  submitCommand,
  success,
  successState,
} from "./helpers.js";

describe("MVP command state machine", () => {
  it("enforces guards, freezes scores atomically, protects reveal privacy, and completes a round", () => {
    const host = actor("host");
    const playerTwo = actor("player-two");
    const playerThree = actor("player-three");
    const service = new MvpGameService({
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });

    const created = createRoom(
      service,
      host,
      "create",
      ["Buah", "Hewan", "Negara"],
      1,
    );
    const roomId = roomIdFromSuccess(created);
    const code = created.snapshot.room.code;
    const joinedTwo = joinRoom(
      service,
      playerTwo,
      "join-two",
      code,
      "Player Two",
    );
    const joinedThree = joinRoom(
      service,
      playerThree,
      "join-three",
      code,
      "Player Three",
    );

    const unauthorizedStart = service.execute(
      startCommand(
        playerTwo,
        "not-host-start",
        roomId,
        joinedThree.snapshot.room.version,
      ),
    );
    assertFailureCode(unauthorizedStart, "NOT_HOST");

    const started = successState(
      service.execute(
        startCommand(host, "start", roomId, joinedThree.snapshot.room.version),
      ),
      "letter_selection",
    );
    expect(started.snapshot.state).toBe("letter_selection");
    expect(started.snapshot.currentRound.candidateLetter).toBe("A");

    const reshuffled = successState(
      service.execute(
        reshuffleCommand(
          host,
          "reshuffle",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "letter_selection",
    );
    expect(reshuffled.snapshot.state).toBe("letter_selection");
    expect(reshuffled.snapshot.currentRound.candidateLetter).toBe("B");

    const beforeStaleAccept = service.getAuthoritativeRoomForTest(roomId);
    const staleAccept = service.execute(
      acceptCommand(
        host,
        "stale-accept",
        roomId,
        started.snapshot.room.version,
        started.snapshot.currentRound.candidateLetter,
      ),
    );
    assertFailureCode(staleAccept, "STALE_STATE");
    expect(service.getAuthoritativeRoomForTest(roomId)).toEqual(
      beforeStaleAccept,
    );

    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          reshuffled.snapshot.room.version,
          reshuffled.snapshot.currentRound.candidateLetter,
        ),
      ),
      "answering",
    );
    expect(answering.snapshot.state).toBe("answering");
    expect(answering.snapshot.currentRound.acceptedLetter).toBe("B");
    expect(
      answering.snapshot.players.every((player) => !("totalScore" in player)),
    ).toBe(true);

    const categories = answering.snapshot.categories;
    const fruit = String(categories[0]?.id);
    const animal = String(categories[1]?.id);
    const country = String(categories[2]?.id);

    let latest = successState(
      service.execute(
        draftCommand(
          host,
          "host-draft",
          roomId,
          answering.snapshot.room.version,
          {
            [fruit]: "éclair",
            [animal]: "\u{10000}x",
            [country]: "",
          },
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        draftCommand(
          playerTwo,
          "two-draft",
          roomId,
          latest.snapshot.room.version,
          {
            [fruit]: "Éclair",
            [animal]: "\u{e000}x",
            [country]: "",
          },
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        submitCommand(
          host,
          "host-submit",
          roomId,
          latest.snapshot.room.version,
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        submitCommand(
          playerTwo,
          "two-submit",
          roomId,
          latest.snapshot.room.version,
        ),
      ),
      "answering",
    );

    const authoritativeBeforeReveal =
      service.getAuthoritativeRoomForTest(roomId);
    const reveal = successState(
      service.execute(
        revealCommand(host, "reveal", roomId, latest.snapshot.room.version),
      ),
      "reveal",
    );
    expect(reveal.snapshot.state).toBe("reveal");
    expect(reveal.snapshot.currentRevealIndex).toBe(0);
    expect(reveal.snapshot.currentCategory.id).toBe(fruit);
    expect(reveal.snapshot.groups).toEqual([
      expect.objectContaining({ displayValue: "Éclair", count: 2, score: 100 }),
    ]);
    expect(reveal.snapshot.categoryScores).toEqual([
      expect.objectContaining({ score: 100 }),
      expect.objectContaining({ score: 100 }),
      expect.objectContaining({ score: 0 }),
    ]);

    const frozen = service.getAuthoritativeRoomForTest(roomId);
    expect(frozen?.rounds[0]?.scoresFrozen).toBe(true);
    expect(frozen?.rounds[0]?.playerScores).toEqual(
      expect.objectContaining({
        [String(frozen?.players[0]?.id)]: 150,
        [String(frozen?.players[1]?.id)]: 150,
        [String(frozen?.players[2]?.id)]: 0,
      }),
    );
    expect(frozen?.players.map((player) => player.totalScore)).toEqual([
      150, 150, 0,
    ]);
    expect(authoritativeBeforeReveal?.rounds[0]?.scoresFrozen).toBe(false);

    const duplicateReveal = successState(
      service.execute(
        revealCommand(host, "reveal", roomId, latest.snapshot.room.version),
      ),
      "reveal",
    );
    expect(duplicateReveal.replayed).toBe(true);
    expect(duplicateReveal.receipt.committedVersion).toBe(
      reveal.receipt.committedVersion,
    );

    const categoryOne = successState(
      service.execute(
        advanceCommand(
          host,
          "advance-one",
          roomId,
          reveal.snapshot.room.version,
          0,
        ),
      ),
      "reveal",
    );
    expect(categoryOne.snapshot.state).toBe("reveal");
    expect(categoryOne.snapshot.currentRevealIndex).toBe(1);
    expect(categoryOne.snapshot.currentCategory.id).toBe(animal);
    expect(categoryOne.snapshot.groups).toEqual([
      expect.objectContaining({
        displayValue: "\u{e000}x",
        count: 1,
        score: 50,
      }),
      expect.objectContaining({
        displayValue: "\u{10000}x",
        count: 1,
        score: 50,
      }),
    ]);
    expect(JSON.stringify(categoryOne.snapshot)).not.toContain("Indonesia");

    const categoryTwo = successState(
      service.execute(
        advanceCommand(
          host,
          "advance-two",
          roomId,
          categoryOne.snapshot.room.version,
          1,
        ),
      ),
      "reveal",
    );
    expect(categoryTwo.snapshot.currentRevealIndex).toBe(2);
    expect(categoryTwo.snapshot.currentCategory.id).toBe(country);

    const roundResult = successState(
      service.execute(
        advanceCommand(
          host,
          "advance-final",
          roomId,
          categoryTwo.snapshot.room.version,
          2,
        ),
      ),
      "round_result",
    );
    expect(roundResult.snapshot.state).toBe("round_result");
    expect(roundResult.snapshot.currentRevealIndex).toBeNull();
    expect(roundResult.snapshot.leaderboard).toHaveLength(3);
    expect(
      roundResult.snapshot.roundScores.map((entry) => entry.score),
    ).toEqual([150, 150, 0]);

    const finalResult = successState(
      service.execute(
        nextRoundCommand(
          host,
          "final",
          roomId,
          roundResult.snapshot.room.version,
          1,
        ),
      ),
      "final_result",
    );
    expect(finalResult.snapshot.state).toBe("final_result");
    expect(finalResult.snapshot.leaderboard[0]?.tied).toBe(true);
  });

  it("rejects a temporary-selection empty pool without mutating authoritative state", () => {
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
    let latest = successState(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
      "letter_selection",
    );

    for (let index = 0; index < pool.length - 1; index += 1) {
      latest = successState(
        service.execute(
          reshuffleCommand(
            host,
            `reshuffle-${index}`,
            roomId,
            latest.snapshot.room.version,
            latest.snapshot.currentRound.candidateLetter,
          ),
        ),
        "letter_selection",
      );
    }

    const before = service.getAuthoritativeRoomForTest(roomId);
    const failure = service.execute(
      reshuffleCommand(
        host,
        "empty-pool",
        roomId,
        latest.snapshot.room.version,
        latest.snapshot.currentRound.candidateLetter,
      ),
    );
    assertFailureCode(failure, "NO_ELIGIBLE_LETTER");
    expect(service.getAuthoritativeRoomForTest(roomId)).toEqual(before);
  });

  it("excludes an accepted letter in the next round", () => {
    const host = actor("host");
    const player = actor("player");
    const service = new MvpGameService({
      letterRandomIndex: () => 0,
      roomCodeRandomIndex: () => 0,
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
    const accepted = started.snapshot.currentRound.candidateLetter;
    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          started.snapshot.room.version,
          accepted,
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
          "advance",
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
          "finish-reveal",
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
          "next",
          roomId,
          roundResult.snapshot.room.version,
          1,
        ),
      ),
      "letter_selection",
    );
    expect(next.snapshot.state).toBe("letter_selection");
    expect(next.snapshot.currentRound.candidateLetter).not.toBe(accepted);
  });

  it("returns stable late-submit and non-host reveal outcomes", () => {
    const host = actor("host");
    const player = actor("player");
    const service = new MvpGameService({
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create", ["Buah", "Hewan"]);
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
    const wrongRound = service.execute(
      revealCommand(
        host,
        "wrong-round",
        roomId,
        answering.snapshot.room.version,
        2,
      ),
    );
    assertFailureCode(wrongRound, "CURRENT_ROUND_MISMATCH");
    const invalidStateAccept = service.execute(
      acceptCommand(
        host,
        "invalid-accept",
        roomId,
        answering.snapshot.room.version,
        started.snapshot.currentRound.candidateLetter,
      ),
    );
    assertFailureCode(invalidStateAccept, "INVALID_STATE");
    const unauthorizedReveal = service.execute(
      revealCommand(
        player,
        "player-reveal",
        roomId,
        answering.snapshot.room.version,
      ),
    );
    assertFailureCode(unauthorizedReveal, "NOT_HOST");
    const revealed = successState(
      service.execute(
        revealCommand(
          host,
          "host-reveal",
          roomId,
          answering.snapshot.room.version,
        ),
      ),
      "reveal",
    );
    const lateSubmit = service.execute(
      submitCommand(
        player,
        "late-submit",
        roomId,
        revealed.snapshot.room.version,
      ),
    );
    assertFailureCode(lateSubmit, "SUBMISSION_LOCKED");
  });
});
