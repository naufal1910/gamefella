import { describe, expect, it } from "vitest";

import {
  availableLetters,
  chooseReshuffledLetter,
  PLAYABLE_LETTER_POOL,
  PLAYABLE_LETTER_POOL_VERSION,
} from "../src/domain/letters.js";
import { DomainError } from "../src/domain/errors.js";

describe("ABC 5 Dasar v1 letter pool", () => {
  it("is versioned, large enough for ten rounds, and excludes Q/X/Z", () => {
    expect(PLAYABLE_LETTER_POOL_VERSION).toBe("abc-5-dasar-v1");
    expect(PLAYABLE_LETTER_POOL.length).toBeGreaterThanOrEqual(10);
    expect(PLAYABLE_LETTER_POOL).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
      "F",
      "G",
      "H",
      "I",
      "J",
      "K",
      "L",
      "M",
      "N",
      "O",
      "P",
      "R",
      "S",
      "T",
      "U",
      "V",
      "W",
      "Y",
    ]);
    expect(PLAYABLE_LETTER_POOL).not.toContain("Q");
    expect(PLAYABLE_LETTER_POOL).not.toContain("X");
    expect(PLAYABLE_LETTER_POOL).not.toContain("Z");
  });

  it("subtracts accepted letters, temporary rejections, and the current candidate", () => {
    expect(
      availableLetters({
        acceptedLetters: ["A"],
        temporarilyRejectedLetters: ["B"],
        currentCandidate: "C",
      }).slice(0, 3),
    ).toEqual(["D", "E", "F"]);

    // A reshuffle rejection is not an accepted letter and is available in a fresh round.
    expect(
      availableLetters({
        acceptedLetters: ["A"],
        temporarilyRejectedLetters: [],
        currentCandidate: null,
      }),
    ).toContain("B");
  });

  it("rejects the current candidate only for this selection cycle", () => {
    const first = chooseReshuffledLetter(
      {
        acceptedLetters: [],
        temporarilyRejectedLetters: [],
        currentCandidate: "A",
      },
      () => 0,
    );
    expect(first).toEqual({ candidateLetter: "B", rejectedLetters: ["A"] });

    const second = chooseReshuffledLetter(
      {
        acceptedLetters: [],
        temporarilyRejectedLetters: first.rejectedLetters,
        currentCandidate: first.candidateLetter,
      },
      () => 0,
    );
    expect(second).toEqual({
      candidateLetter: "C",
      rejectedLetters: ["A", "B"],
    });
  });

  it("returns a retryable, non-mutating failure when no candidate remains", () => {
    const rejectedLetters = PLAYABLE_LETTER_POOL.slice(1);
    const input = {
      acceptedLetters: [],
      temporarilyRejectedLetters: rejectedLetters,
      currentCandidate: PLAYABLE_LETTER_POOL[0] as string,
    };
    const before = structuredClone(input);

    let error: unknown;
    try {
      chooseReshuffledLetter(input, () => 0);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("NO_ELIGIBLE_LETTER");
    expect((error as DomainError).retryable).toBe(true);
    expect(input).toEqual(before);
  });
});
