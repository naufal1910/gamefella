import {
  clientSafeError,
  type ClientSafeDomainError,
  toClientSafeError,
} from "../../domain/errors";
import type {
  CreateRoomCommand,
  JoinRoomCommand,
  StartGameCommand,
} from "../../domain/commands";
import { validateCreateRoomPayload } from "../../domain/room-validation";
import { normalizeRoomCode } from "../../domain/room-code";
import { validateDisplayName } from "../../domain/text";
import type { RoomId } from "../../domain/types";
import {
  clientSafeProviderError,
  parseRoomMutationResponse,
  type RoomMutationResponse,
} from "./response";
import type { ServerSupabaseClient } from "../../lib/supabase/server";

export type { RoomMutationResponse } from "./response";

export type RoomStartResponse =
  | {
      readonly ok: true;
      readonly kind: "not_implemented";
      readonly roomId: RoomId;
    }
  | { readonly ok: false; readonly error: ClientSafeDomainError };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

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

const actorIsValid = (command: {
  readonly actor: { readonly authUserId: string; readonly sessionId: string };
  readonly idempotencyKey: string;
}): boolean =>
  command.actor.authUserId.trim() !== "" &&
  command.actor.sessionId.trim() !== "" &&
  command.idempotencyKey.trim() !== "" &&
  command.idempotencyKey.length <= 128;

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
    return parseRoomMutationResponse(data, error);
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
    return parseRoomMutationResponse(data, error);
  } catch {
    return unavailable();
  }
};

export const executeRoomStart = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: StartGameCommand,
): Promise<RoomStartResponse> => {
  if (
    !actorIsValid(command) ||
    !isUuid(String(command.roomId)) ||
    command.currentRoundNumber !== 0 ||
    command.expectedVersion === null
  ) {
    return {
      ok: false,
      error: clientSafeError("INVALID_COMMAND"),
    };
  }

  try {
    const { data, error } = await client.rpc("room_start", {
      target_room_id: String(command.roomId),
      expected_version: command.expectedVersion,
      p_idempotency_key: String(command.idempotencyKey),
    });
    if (error !== null || data === null) {
      return {
        ok: false,
        error: clientSafeError("SERVICE_UNAVAILABLE"),
      };
    }
    const record = asRecord(data);
    if (record?.ok === false) {
      const domainError = clientSafeProviderError(data);
      if (domainError.code === "NOT_IMPLEMENTED") {
        return {
          ok: false,
          error: domainError,
        };
      }
      return { ok: false, error: domainError };
    }
    return {
      ok: true,
      kind: "not_implemented",
      roomId: command.roomId,
    };
  } catch {
    return {
      ok: false,
      error: clientSafeError("SERVICE_UNAVAILABLE"),
    };
  }
};
