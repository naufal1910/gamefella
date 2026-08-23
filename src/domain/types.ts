export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type RoomId = Brand<string, "RoomId">;
export type PlayerId = Brand<string, "PlayerId">;
export type CategoryId = Brand<string, "CategoryId">;
export type RoundId = Brand<string, "RoundId">;
export type SubmissionId = Brand<string, "SubmissionId">;
export type IdempotencyKey = Brand<string, "IdempotencyKey">;
export type RoomCode = Brand<string, "RoomCode">;

export const asRoomId = (value: string): RoomId => value as RoomId;
export const asPlayerId = (value: string): PlayerId => value as PlayerId;
export const asCategoryId = (value: string): CategoryId => value as CategoryId;
export const asRoundId = (value: string): RoundId => value as RoundId;
export const asSubmissionId = (value: string): SubmissionId =>
  value as SubmissionId;
export const asIdempotencyKey = (value: string): IdempotencyKey =>
  value as IdempotencyKey;
export const asRoomCode = (value: string): RoomCode => value as RoomCode;

export const MVP_GAME_TYPE = "abc_five_basics" as const;
export type MvpGameType = typeof MVP_GAME_TYPE;

/** Gameplay states are intentionally finite. `expired` is a terminal room-lifecycle state. */
export type RoomState =
  | "lobby"
  | "letter_selection"
  | "answering"
  | "reveal"
  | "round_result"
  | "final_result"
  | "closed"
  | "expired";

export type RoundState =
  "letter_selection" | "answering" | "reveal" | "round_result";
export type SubmissionStatus = "draft" | "submitted";
export type ConnectionStatus = "online" | "reconnecting" | "offline";

export interface AuthenticatedActor {
  readonly authUserId: string;
  readonly sessionId: string;
}

export interface Category {
  readonly id: CategoryId;
  readonly roomId: RoomId;
  readonly name: string;
  readonly normalizedName: string;
  readonly sortOrder: number;
}

export interface Player {
  readonly id: PlayerId;
  readonly roomId: RoomId;
  readonly authUserId: string;
  sessionId: string;
  readonly displayName: string;
  readonly normalizedName: string;
  readonly joinedOrder: number;
  readonly isHost: boolean;
  connectionStatus: ConnectionStatus;
  readonly joinedAt: string;
  lastSeenAt: string;
  graceUntil: string | null;
  totalScore: number;
}

export interface Answer {
  readonly id: string;
  readonly submissionId: SubmissionId;
  readonly categoryId: CategoryId;
  rawValue: string;
  normalizedValue: string;
  score: number | null;
}

export interface Submission {
  readonly id: SubmissionId;
  readonly roomId: RoomId;
  readonly roundId: RoundId;
  readonly playerId: PlayerId;
  status: SubmissionStatus;
  answers: Answer[];
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
}

export interface Round {
  readonly id: RoundId;
  readonly roomId: RoomId;
  readonly roundNumber: number;
  status: RoundState;
  candidateLetter: string;
  rejectedLetters: string[];
  /** Rejections are scoped to this round's current selection cycle. */
  selectionCycle?: number;
  /** Independent durable round mutation version; room.version guards commands. */
  version?: number;
  /** Internal receipt identity for the last authoritative round mutation. */
  lastCommandIdempotencyKey?: string | null;
  acceptedLetter: string | null;
  currentRevealIndex: number | null;
  submissions: Submission[];
  scoresFrozen: boolean;
  revealedAt: string | null;
  completedAt: string | null;
  /** Scores are authoritative only after `scoresFrozen` becomes true. */
  categoryScores: Record<string, Record<string, number>>;
  playerScores: Record<string, number>;
}

export interface Room {
  readonly id: RoomId;
  readonly code: RoomCode;
  readonly gameType: MvpGameType;
  state: RoomState;
  readonly hostPlayerId: PlayerId;
  readonly totalRounds: number;
  currentRoundNumber: number | null;
  currentRevealIndex: number | null;
  version: number;
  categories: Category[];
  players: Player[];
  rounds: Round[];
  acceptedLetters: string[];
  readonly poolVersion: string;
  createdAt: string;
  updatedAt: string;
  lastMeaningfulActivityAt: string;
  expiresAt: string;
  expiredAt: string | null;
}

export interface RoomDiscovery {
  readonly roomId: RoomId;
  readonly code: RoomCode;
  readonly state: RoomState;
  readonly requiresAuthenticatedActor: true;
  readonly isPassword: false;
}

export interface LeaderboardEntry {
  readonly playerId: PlayerId;
  readonly displayName: string;
  readonly totalScore: number;
  /** Stable join-order position, not a score rank that reorders ties. */
  readonly rank: number;
  readonly tied: boolean;
  readonly label: string;
}
