import type { LauncherFixture } from "./launcher";
import type { SanitizedSnapshot } from "@/src/domain/snapshots";

const roomId = "00000000-0000-4000-8000-000000000001";
const hostId = "00000000-0000-4000-8000-000000000002";
const guestId = "00000000-0000-4000-8000-000000000003";
const categoryId = "00000000-0000-4000-8000-000000000004";
const hostile = '<img src=x onerror="alert(1)"> **Nama**';
const players = [
  {
    id: hostId,
    displayName: hostile,
    isHost: true,
    joinedOrder: 1,
    connectionStatus: "online",
  },
  {
    id: guestId,
    displayName: "Pemain Dua",
    isHost: false,
    joinedOrder: 2,
    connectionStatus: "reconnecting",
  },
];
const categories = [{ id: categoryId, name: "Nama", sortOrder: 0 }];
const room = (state: string) => ({
  id: roomId,
  code: "ABC123",
  state,
  version: 4,
  totalRounds: 1,
  currentRoundNumber: state === "lobby" ? null : 1,
});

const snapshots = {
  lobby: {
    state: "lobby",
    room: room("lobby"),
    players,
    playerCount: 2,
    maxPlayers: 8,
    categories,
  },
  selection: {
    state: "letter_selection",
    room: room("letter_selection"),
    players,
    categories,
    currentRound: {
      roundNumber: 1,
      candidateLetter: "A",
      acceptedLetter: null,
      selectionCycle: 0,
      version: 1,
    },
    currentRevealIndex: null,
  },
  answering: {
    state: "answering",
    room: room("answering"),
    players: players.map((player) => ({ ...player, hasSubmitted: false })),
    categories,
    currentRound: { roundNumber: 1, acceptedLetter: "A" },
    ownSubmission: {
      status: "draft",
      answers: [{ categoryId, rawValue: "", normalizedValue: "" }],
    },
    currentRevealIndex: null,
  },
  reveal: {
    state: "reveal",
    room: room("reveal"),
    players,
    currentRound: { roundNumber: 1, acceptedLetter: "A" },
    currentRevealIndex: 0,
    currentCategory: { id: categoryId, name: "Nama", sortOrder: 0, index: 0 },
    groups: [
      {
        displayValue: hostile,
        normalizedValue: "nama",
        playerIds: [hostId],
        count: 1,
        score: 100,
      },
    ],
    categoryScores: [
      { playerId: hostId, score: 100 },
      { playerId: guestId, score: 0 },
    ],
  },
  round: {
    state: "round_result",
    room: room("round_result"),
    players,
    currentRound: { roundNumber: 1, acceptedLetter: "A" },
    roundScores: [
      { playerId: hostId, displayName: hostile, score: 100 },
      { playerId: guestId, displayName: "Pemain Dua", score: 0 },
    ],
    leaderboard: [
      {
        rank: 1,
        playerId: hostId,
        displayName: hostile,
        totalScore: 100,
        tied: false,
        label: "100",
      },
      {
        rank: 2,
        playerId: guestId,
        displayName: "Pemain Dua",
        totalScore: 0,
        tied: false,
        label: "0",
      },
    ],
    currentRevealIndex: null,
  },
  final: {
    state: "final_result",
    room: room("final_result"),
    players,
    leaderboard: [
      {
        rank: 1,
        playerId: hostId,
        displayName: hostile,
        totalScore: 100,
        tied: false,
        label: "100",
      },
      {
        rank: 2,
        playerId: guestId,
        displayName: "Pemain Dua",
        totalScore: 0,
        tied: false,
        label: "0",
      },
    ],
    currentRevealIndex: null,
  },
} as unknown as Record<string, SanitizedSnapshot>;

export const browserSnapshot = (name: string): SanitizedSnapshot | undefined =>
  snapshots[name];

export const browserFixture = (
  name: string | undefined,
): LauncherFixture | undefined => {
  if (process.env.NODE_ENV === "production" || name === undefined)
    return undefined;
  const reconnecting = name === "reconnecting";
  const snapshot = snapshots[reconnecting ? "answering" : name];
  return snapshot === undefined
    ? undefined
    : {
        roomId,
        actorPlayerId: hostId,
        snapshot,
        connection: reconnecting ? "reconnecting" : "online",
      };
};
