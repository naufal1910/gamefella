import { expect } from "vitest";

import type {
  AcceptLetterCommand,
  AdvanceRevealCommand,
  CreateRoomCommand,
  JoinRoomCommand,
  NextRoundCommand,
  ReconnectSessionCommand,
  ReshuffleLetterCommand,
  RevealRoundCommand,
  StartGameCommand,
  SubmitAnswerCommand,
  UpdateDraftCommand,
} from "../src/domain/commands.js";
import {
  asIdempotencyKey,
  asRoomId,
  type AuthenticatedActor,
  type RoomId,
} from "../src/domain/types.js";
import {
  MvpGameService,
  type CommandOutcome,
  type CommandSuccess,
} from "../src/domain/service.js";
import type { SanitizedSnapshot } from "../src/domain/snapshots.js";

export const actor = (
  authUserId: string,
  sessionId = `${authUserId}-session`,
): AuthenticatedActor => ({
  authUserId,
  sessionId,
});

export const key = (value: string) => asIdempotencyKey(value);

export const success = (outcome: CommandOutcome): CommandSuccess => {
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) {
    throw new Error(`Expected success, got ${outcome.error.code}`);
  }
  return outcome;
};

export const successState = <State extends SanitizedSnapshot["state"]>(
  outcome: CommandOutcome,
  state: State,
): CommandSuccess & {
  readonly snapshot: Extract<SanitizedSnapshot, { readonly state: State }>;
} => {
  const result = success(outcome);
  expect(result.snapshot.state).toBe(state);
  return result as CommandSuccess & {
    readonly snapshot: Extract<SanitizedSnapshot, { readonly state: State }>;
  };
};

export const createRoomCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  categories: readonly string[] = ["Buah", "Hewan", "Negara"],
  totalRounds = 1,
): CreateRoomCommand => ({
  type: "room.create",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId: null,
  currentRoundNumber: null,
  expectedVersion: null,
  payload: { displayName: "Host", totalRounds, categories },
});

export const joinRoomCommand = (
  player: AuthenticatedActor,
  idempotencyKey: string,
  roomCode: string,
  displayName: string,
): JoinRoomCommand => ({
  type: "room.join",
  actor: player,
  idempotencyKey: key(idempotencyKey),
  roomId: null,
  currentRoundNumber: null,
  expectedVersion: null,
  payload: { roomCode, displayName },
});

export const startCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
): StartGameCommand => ({
  type: "game.start",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber: 0,
  expectedVersion: version,
  payload: {},
});

export const reshuffleCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  candidateLetter: string,
  currentRoundNumber = 1,
): ReshuffleLetterCommand => ({
  type: "letter.reshuffle",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: { expectedCandidateLetter: candidateLetter },
});

export const acceptCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  candidateLetter: string,
  currentRoundNumber = 1,
): AcceptLetterCommand => ({
  type: "letter.accept",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: { expectedCandidateLetter: candidateLetter },
});

export const draftCommand = (
  player: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  answers: Readonly<Record<string, string>>,
  currentRoundNumber = 1,
): UpdateDraftCommand => ({
  type: "answer.update_draft",
  actor: player,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: { answers },
});

export const submitCommand = (
  player: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  currentRoundNumber = 1,
): SubmitAnswerCommand => ({
  type: "answer.submit",
  actor: player,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: {},
});

export const revealCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  currentRoundNumber = 1,
): RevealRoundCommand => ({
  type: "round.reveal",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: {},
});

export const advanceCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  expectedRevealIndex: number,
  currentRoundNumber = 1,
): AdvanceRevealCommand => ({
  type: "reveal.next_category",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: { expectedRevealIndex },
});

export const nextRoundCommand = (
  host: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  version: number,
  currentRoundNumber: number,
): NextRoundCommand => ({
  type: "round.next",
  actor: host,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: version,
  payload: {},
});

export const reconnectCommand = (
  player: AuthenticatedActor,
  idempotencyKey: string,
  roomId: RoomId,
  currentRoundNumber: number | null,
): ReconnectSessionCommand => ({
  type: "session.reconnect",
  actor: player,
  idempotencyKey: key(idempotencyKey),
  roomId,
  currentRoundNumber,
  expectedVersion: null,
  payload: {},
});

export const roomIdFrom = (outcome: CommandOutcome): RoomId =>
  asRoomId(success(outcome).roomId);

export const createRoom = (
  service: MvpGameService,
  host: AuthenticatedActor = actor("host"),
  idempotencyKey = "create",
  categories: readonly string[] = ["Buah", "Hewan", "Negara"],
  totalRounds = 1,
) =>
  success(
    service.execute(
      createRoomCommand(host, idempotencyKey, categories, totalRounds),
    ),
  );

export const joinRoom = (
  service: MvpGameService,
  player: AuthenticatedActor,
  idempotencyKey: string,
  roomCode: string,
  displayName: string,
) =>
  success(
    service.execute(
      joinRoomCommand(player, idempotencyKey, roomCode, displayName),
    ),
  );

export const roomIdFromSuccess = (outcome: CommandSuccess): RoomId =>
  outcome.roomId;

export const assertFailureCode = (
  outcome: CommandOutcome,
  code: string,
): void => {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) {
    throw new Error("Expected command failure");
  }
  expect(outcome.error.code).toBe(code);
};

export const id = (value: string): RoomId => asRoomId(value);
