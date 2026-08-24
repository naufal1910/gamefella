import { clientSafeError, toClientSafeError } from "../../domain/errors";
import type {
  AcceptLetterCommand,
  AdvanceRevealCommand,
  CreateRoomCommand,
  JoinRoomCommand,
  NextRoundCommand,
  ReconnectSessionCommand,
  ReshuffleLetterCommand,
  RevealRoundCommand,
  RoomScopedCommandBase,
  StartGameCommand,
  SubmitAnswerCommand,
  UpdateDraftCommand,
} from "../../domain/commands";
import { validateCreateRoomPayload } from "../../domain/room-validation";
import { normalizeRoomCode } from "../../domain/room-code";
import { validateDisplayName } from "../../domain/text";
import {
  parseRoomMutationResponse,
  type RoomMutationResponse,
} from "./response";
import type { ServerSupabaseClient } from "../../lib/supabase/server";

export type { RoomMutationResponse } from "./response";

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
    value,
  );

const invalid = (): RoomMutationResponse => ({
  ok: false,
  error: clientSafeError("INVALID_COMMAND"),
});

const unavailable = (): RoomMutationResponse => ({
  ok: false,
  error: clientSafeError("SERVICE_UNAVAILABLE"),
});

const ALL_SNAPSHOT_STATES = [
  "lobby",
  "letter_selection",
  "answering",
  "reveal",
  "round_result",
  "final_result",
  "closed",
  "expired",
] as const;

const actorIsValid = (command: {
  readonly actor?: {
    readonly authUserId?: unknown;
    readonly sessionId?: unknown;
  };
  readonly idempotencyKey?: unknown;
}): boolean =>
  typeof command.actor?.authUserId === "string" &&
  typeof command.actor?.sessionId === "string" &&
  command.actor.authUserId.trim() !== "" &&
  command.actor.sessionId.trim() !== "" &&
  typeof command.idempotencyKey === "string" &&
  command.idempotencyKey.trim() !== "" &&
  command.idempotencyKey.length <= 128;

const scopedCommandIsValid = (
  command: RoomScopedCommandBase,
  expectedRound: number,
  candidate?: string,
  candidateRequired = false,
): boolean =>
  actorIsValid(command) &&
  isUuid(String(command.roomId)) &&
  command.currentRoundNumber === expectedRound &&
  Number.isInteger(command.expectedVersion) &&
  command.expectedVersion >= 0 &&
  (!candidateRequired && candidate === undefined
    ? true
    : candidate !== undefined && /^[A-Z]$/u.test(candidate));

export const executeRoomCreate = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: CreateRoomCommand,
): Promise<RoomMutationResponse> => {
  if (!actorIsValid(command)) {
    return invalid();
  }
  let payload: ReturnType<typeof validateCreateRoomPayload>;
  try {
    payload = validateCreateRoomPayload(command.payload);
  } catch (error) {
    return { ok: false, error: toClientSafeError(error) };
  }

  try {
    const { data, error } = await client.rpc("room_create", {
      p_display_name: payload.displayName,
      p_total_rounds: payload.totalRounds,
      p_categories: [...payload.categories],
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "lobby");
  } catch {
    return unavailable();
  }
};

export const executeReconnectSession = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: ReconnectSessionCommand,
): Promise<RoomMutationResponse> => {
  if (
    !actorIsValid(command) ||
    !isUuid(String(command.roomId)) ||
    (command.currentRoundNumber !== null &&
      (!Number.isInteger(command.currentRoundNumber) ||
        command.currentRoundNumber < 0))
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("room_reconnect", {
      target_room_id: String(command.roomId),
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, ALL_SNAPSHOT_STATES);
  } catch {
    return unavailable();
  }
};

export const executeRoomJoin = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: JoinRoomCommand,
): Promise<RoomMutationResponse> => {
  if (!actorIsValid(command)) {
    return invalid();
  }
  let roomCode: string;
  let displayName: string;
  try {
    roomCode = String(normalizeRoomCode(command.payload.roomCode));
    displayName = validateDisplayName(command.payload.displayName);
  } catch (error) {
    return { ok: false, error: toClientSafeError(error) };
  }

  try {
    const { data, error } = await client.rpc("room_join", {
      p_room_code: roomCode,
      p_display_name: displayName,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "lobby");
  } catch {
    return unavailable();
  }
};

export const executeRoomStart = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: StartGameCommand,
): Promise<RoomMutationResponse> => {
  if (!scopedCommandIsValid(command, 0) || command.expectedVersion === null) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("room_start", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "letter_selection");
  } catch {
    return unavailable();
  }
};

export const executeLetterReshuffle = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: ReshuffleLetterCommand,
): Promise<RoomMutationResponse> => {
  const expectedCandidateLetter =
    typeof command.payload?.expectedCandidateLetter === "string"
      ? command.payload.expectedCandidateLetter
      : undefined;
  if (
    expectedCandidateLetter === undefined ||
    !scopedCommandIsValid(
      command,
      command.currentRoundNumber,
      expectedCandidateLetter,
      true,
    ) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("letter_reshuffle", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_candidate_letter: expectedCandidateLetter,
      expected_round_number: command.currentRoundNumber,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "letter_selection");
  } catch {
    return unavailable();
  }
};

export const executeLetterAccept = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: AcceptLetterCommand,
): Promise<RoomMutationResponse> => {
  const expectedCandidateLetter =
    typeof command.payload?.expectedCandidateLetter === "string"
      ? command.payload.expectedCandidateLetter
      : undefined;
  if (
    expectedCandidateLetter === undefined ||
    !scopedCommandIsValid(
      command,
      command.currentRoundNumber,
      expectedCandidateLetter,
      true,
    ) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("letter_accept", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_candidate_letter: expectedCandidateLetter,
      expected_round_number: command.currentRoundNumber,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "answering");
  } catch {
    return unavailable();
  }
};

const isAnswerMap = (
  value: unknown,
): value is Readonly<Record<string, string>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([categoryId, answer]) => isUuid(categoryId) && typeof answer === "string",
  );
};

export const executeAnswerUpdateDraft = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: UpdateDraftCommand,
): Promise<RoomMutationResponse> => {
  if (
    !scopedCommandIsValid(command, command.currentRoundNumber) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null ||
    !isAnswerMap(command.payload?.answers)
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("answer_update_draft", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_round_number: command.currentRoundNumber,
      p_answers: command.payload.answers,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "answering");
  } catch {
    return unavailable();
  }
};

/** Short feature name retained for callers that model the command as `answer.draft`. */
export const executeAnswerDraft = executeAnswerUpdateDraft;

export const executeAnswerSubmit = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: SubmitAnswerCommand,
): Promise<RoomMutationResponse> => {
  if (
    !scopedCommandIsValid(command, command.currentRoundNumber) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("answer_submit", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_round_number: command.currentRoundNumber,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "answering");
  } catch {
    return unavailable();
  }
};

export const executeSubmitAnswer = executeAnswerSubmit;

export const executeRevealRound = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: RevealRoundCommand,
): Promise<RoomMutationResponse> => {
  if (
    !scopedCommandIsValid(command, command.currentRoundNumber) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("round_reveal", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_round_number: command.currentRoundNumber,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(data, error, "reveal");
  } catch {
    return unavailable();
  }
};

export const executeAdvanceReveal = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: AdvanceRevealCommand,
  expectedState: "reveal" | "round_result" = "reveal",
): Promise<RoomMutationResponse> => {
  if (
    !scopedCommandIsValid(command, command.currentRoundNumber) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null ||
    !Number.isInteger(command.payload?.expectedRevealIndex) ||
    command.payload.expectedRevealIndex < 0
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("reveal_next_category", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_round_number: command.currentRoundNumber,
      expected_reveal_index: command.payload.expectedRevealIndex,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(
      data,
      error,
      expectedState === "reveal" ? ["reveal", "round_result"] : expectedState,
    );
  } catch {
    return unavailable();
  }
};

export const executeNextRound = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: NextRoundCommand,
  expectedState: "letter_selection" | "final_result" = "letter_selection",
): Promise<RoomMutationResponse> => {
  if (
    !scopedCommandIsValid(command, command.currentRoundNumber) ||
    command.currentRoundNumber < 1 ||
    command.expectedVersion === null
  ) {
    return invalid();
  }

  try {
    const { data, error } = await client.rpc("round_next", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      expected_round_number: command.currentRoundNumber,
      p_idempotency_key: String(command.idempotencyKey),
    });
    return parseRoomMutationResponse(
      data,
      error,
      expectedState === "letter_selection"
        ? ["letter_selection", "final_result"]
        : expectedState,
    );
  } catch {
    return unavailable();
  }
};
