import {
  DOMAIN_ERROR_CODES,
  clientSafeError,
  type ClientSafeDomainError,
  type DomainErrorCode,
} from "../../domain/errors";
import { parseSanitizedSnapshot } from "./sync";
import {
  asPlayerId,
  asRoomId,
  type PlayerId,
  type RoomId,
} from "../../domain/types";
import type { SanitizedSnapshot } from "../../domain/snapshots";

export type RoomMutationResponse =
  | {
      readonly ok: true;
      readonly kind: "snapshot";
      readonly replayed: boolean;
      readonly roomId: RoomId;
      readonly actorPlayerId: PlayerId | null;
      readonly snapshot: SanitizedSnapshot;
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

const isDomainErrorCode = (value: unknown): value is DomainErrorCode =>
  typeof value === "string" &&
  (DOMAIN_ERROR_CODES as readonly string[]).includes(value);

const errorFromProviderResult = (value: unknown): ClientSafeDomainError => {
  const record = asRecord(value);
  const error = asRecord(record?.error);
  return isDomainErrorCode(error?.code)
    ? clientSafeError(error.code)
    : clientSafeError("SERVICE_UNAVAILABLE");
};

const unavailable = (): RoomMutationResponse => ({
  ok: false,
  error: clientSafeError("SERVICE_UNAVAILABLE"),
});

export const parseRoomMutationResponse = (
  data: unknown,
  error: unknown | null = null,
  expectedState:
    | SanitizedSnapshot["state"]
    | readonly SanitizedSnapshot["state"][] = "lobby",
): RoomMutationResponse => {
  if (error !== null || data === null) {
    return unavailable();
  }
  const record = asRecord(data);
  if (record?.ok === false) {
    return {
      ok: false,
      error: errorFromProviderResult(data),
    };
  }
  if (
    record?.ok !== true ||
    record.kind !== "snapshot" ||
    typeof record.replayed !== "boolean" ||
    typeof record.roomId !== "string" ||
    !isUuid(record.roomId)
  ) {
    return unavailable();
  }
  const snapshot = parseSanitizedSnapshot(record.snapshot);
  const expectedStates = Array.isArray(expectedState)
    ? expectedState
    : [expectedState];
  const actorPlayerId =
    typeof record.actorPlayerId === "string" && isUuid(record.actorPlayerId)
      ? asPlayerId(record.actorPlayerId)
      : null;
  if (snapshot === null || !expectedStates.includes(snapshot.state)) {
    return unavailable();
  }
  return {
    ok: true,
    kind: "snapshot",
    replayed: record.replayed,
    roomId: asRoomId(record.roomId),
    actorPlayerId,
    snapshot,
  };
};

export const clientSafeProviderError = (
  value: unknown,
): ClientSafeDomainError => errorFromProviderResult(value);
