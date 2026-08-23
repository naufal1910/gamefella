import { describe, expect, it } from "vitest";

import {
  discoveryLookup,
  generateRoomCode,
  normalizeRoomCode,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from "../src/domain/room-code.js";
import { DomainError } from "../src/domain/errors.js";

describe("room-code contract", () => {
  it("uses a six-character uppercase ambiguity-reduced alphabet", () => {
    expect(ROOM_CODE_LENGTH).toBe(6);
    expect(ROOM_CODE_ALPHABET).not.toMatch(/[IO01]/u);
    expect(
      [...ROOM_CODE_ALPHABET].every(
        (character) => character === character.toUpperCase(),
      ),
    ).toBe(true);

    const code = generateRoomCode(() => false, { randomIndex: () => 0 });
    expect(code).toHaveLength(6);
    expect(code).toBe("AAAAAA");
    expect(code).toBe(code.toUpperCase());
  });

  it("normalizes lookup case-insensitively but rejects malformed handles", () => {
    expect(normalizeRoomCode("aBcDeF")).toBe("ABCDEF");
    expect(discoveryLookup("aBcDeF", (code) => code === "ABCDEF")).toEqual({
      code: "ABCDEF",
      found: true,
    });
    expect(() => normalizeRoomCode("ABC12")).toThrowError(DomainError);
    expect(() => normalizeRoomCode("ABC10I")).toThrowError(DomainError);
  });

  it("checks collisions before returning a candidate", () => {
    let calls = 0;
    let candidatesChecked = 0;
    const code = generateRoomCode(
      () => {
        candidatesChecked += 1;
        return candidatesChecked === 1;
      },
      {
        randomIndex: () => {
          const index = calls < ROOM_CODE_LENGTH ? 0 : 1;
          calls += 1;
          return index;
        },
      },
    );
    expect(candidatesChecked).toBe(2);
    expect(code).toBe("BBBBBB");
  });

  it("does not treat a code as a password or authorization", () => {
    const discovery = discoveryLookup("ABCDEF", () => true);
    expect(discovery).toEqual({ code: "ABCDEF", found: true });
    expect(discovery).not.toHaveProperty("authUserId");
    expect(discovery).not.toHaveProperty("isAuthorized");
  });
});
