import { describe, expect, it } from "vitest";

import { calculateFrozenRoundScores } from "../src/domain/scoring.js";
import {
  characterCount,
  normalizeAnswer,
  truncateCharacters,
} from "../src/domain/text.js";
import {
  asCategoryId,
  asPlayerId,
  asRoomId,
  asRoundId,
  asSubmissionId,
  type Category,
  type Player,
  type Round,
} from "../src/domain/types.js";

describe("normalization and authoritative scoring", () => {
  it("normalizes only outer whitespace, case, and repeated spaces", () => {
    expect(normalizeAnswer("  JERUK   MANIS ")).toBe("jeruk manis");
    expect(normalizeAnswer("Jambu")).not.toBe(normalizeAnswer("Jambu Air"));
  });

  it("counts and truncates answer text by Unicode code point", () => {
    const eightyEmoji = "😀".repeat(80);

    expect(characterCount(eightyEmoji)).toBe(80);
    expect(truncateCharacters(`${eightyEmoji}x`, 80)).toBe(eightyEmoji);
    expect(truncateCharacters("", 80)).toBe("");
  });

  it("calculates 100 for matches, 50 for unique, and 0 for empty/unsubmitted", () => {
    const roomId = asRoomId("room");
    const category: Category = {
      id: asCategoryId("category"),
      roomId,
      name: "Buah",
      normalizedName: "buah",
      sortOrder: 0,
    };
    const players: Player[] = [
      player("p1", roomId, 0),
      player("p2", roomId, 1),
      player("p3", roomId, 2),
    ];
    const round: Round = {
      id: asRoundId("round"),
      roomId,
      roundNumber: 1,
      status: "answering",
      candidateLetter: "A",
      rejectedLetters: [],
      acceptedLetter: "A",
      currentRevealIndex: null,
      submissions: [
        submission("s1", "p1", "Jeruk", "submitted"),
        submission("s2", "p2", " jeruk ", "submitted"),
        submission("s3", "p3", "Apel", "draft"),
      ],
      scoresFrozen: false,
      revealedAt: null,
      completedAt: null,
      categoryScores: {},
      playerScores: {},
    };

    const frozen = calculateFrozenRoundScores(round, [category], players);
    expect(frozen.categoryScores.category).toEqual({ p1: 100, p2: 100, p3: 0 });
    expect(frozen.playerScores).toEqual({ p1: 100, p2: 100, p3: 0 });
    expect(round.scoresFrozen).toBe(false);
  });
});

const player = (
  id: string,
  roomId: ReturnType<typeof asRoomId>,
  joinedOrder: number,
): Player => ({
  id: asPlayerId(id),
  roomId,
  authUserId: id,
  sessionId: `${id}-session`,
  displayName: id,
  normalizedName: id,
  joinedOrder,
  isHost: joinedOrder === 0,
  connectionStatus: "online",
  joinedAt: "2025-01-01T00:00:00.000Z",
  lastSeenAt: "2025-01-01T00:00:00.000Z",
  graceUntil: null,
  totalScore: 0,
});

const submission = (
  id: string,
  playerId: string,
  value: string,
  status: "draft" | "submitted",
) => ({
  id: asSubmissionId(id),
  roomId: asRoomId("room"),
  roundId: asRoundId("round"),
  playerId: asPlayerId(playerId),
  status,
  answers: [
    {
      id: `${id}-answer`,
      submissionId: asSubmissionId(id),
      categoryId: asCategoryId("category"),
      rawValue: value,
      normalizedValue: normalizeAnswer(value),
      score: null,
    },
  ],
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
  submittedAt: status === "submitted" ? "2025-01-01T00:00:00.000Z" : null,
});
