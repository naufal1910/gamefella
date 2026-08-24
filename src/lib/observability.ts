import { DOMAIN_ERROR_CODES } from "@/src/domain/errors";

/**
 * The operational log contract is deliberately smaller than a request or
 * provider response. Keep this list in sync with the approved M7 fields.
 */
export const OPERATIONAL_LOG_FIELDS = [
  "room_id",
  "player_id",
  "command",
  "room_version_before",
  "room_version_after",
  "state_before",
  "state_after",
  "error_code",
  "duration_ms",
] as const;

export type OperationalLogField = (typeof OPERATIONAL_LOG_FIELDS)[number];

type OperationalResult = {
  readonly ok?: unknown;
  readonly roomId?: unknown;
  readonly actorPlayerId?: unknown;
  readonly snapshot?: unknown;
  readonly error?: { readonly code?: unknown };
};

export type OperationalCommand = {
  /** Accepts the domain command's `type` or an explicit operational command. */
  readonly command?: string;
  readonly type?: string;
  readonly roomId?: unknown;
  readonly expectedVersion?: unknown;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ROOM_STATES = new Set([
  "lobby",
  "letter_selection",
  "answering",
  "reveal",
  "round_result",
  "final_result",
  "closed",
  "expired",
]);

const EXPECTED_STATE: Readonly<Record<string, string | null>> = {
  "room.create": null,
  "room.join": "lobby",
  "game.start": "lobby",
  "letter.reshuffle": "letter_selection",
  "letter.accept": "letter_selection",
  "answer.update_draft": "answering",
  "answer.submit": "answering",
  "round.reveal": "answering",
  "reveal.next_category": "reveal",
  "round.next": "round_result",
  "session.reconnect": null,
  "room.sync": null,
};

const safeId = (value: unknown): string | undefined =>
  typeof value === "string" && UUID_PATTERN.test(value) ? value : undefined;

const safeVersion = (value: unknown): number | null =>
  Number.isInteger(value) && Number(value) >= 0 ? Number(value) : null;

const safeState = (value: unknown): string | null =>
  typeof value === "string" && ROOM_STATES.has(value) ? value : null;

const resultRecord = (value: unknown): OperationalResult | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as OperationalResult;
};

const snapshotRecord = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const safeErrorCode = (value: unknown): string =>
  typeof value === "string" &&
  (DOMAIN_ERROR_CODES as readonly string[]).includes(value)
    ? value
    : "SERVICE_UNAVAILABLE";

/**
 * Emit one allow-listed JSON record. Never pass request bodies or provider
 * errors to this function: answer text, display names, tokens, and secrets do
 * not have a field in this contract and therefore cannot be logged.
 */
export const logOperationalCommand = (
  command: OperationalCommand,
  result: unknown,
  startedAt: number,
): void => {
  const parsedResult = resultRecord(result);
  const snapshot = snapshotRecord(parsedResult?.snapshot);
  const room = snapshotRecord(snapshot?.room);
  const duration = Math.max(0, Date.now() - startedAt);
  const commandName = command.command ?? command.type ?? "unknown";
  const record: Record<OperationalLogField, string | number | null> = {
    command: commandName,
    room_id: safeId(command.roomId) ?? safeId(parsedResult?.roomId) ?? null,
    player_id: safeId(parsedResult?.actorPlayerId) ?? null,
    room_version_before: safeVersion(command.expectedVersion),
    room_version_after: safeVersion(room?.version),
    state_before: EXPECTED_STATE[commandName] ?? null,
    state_after: safeState(snapshot?.state),
    error_code: null,
    duration_ms: duration,
  };

  if (parsedResult?.ok !== true) {
    record.error_code = safeErrorCode(parsedResult?.error?.code);
  }

  // Keep this as a single structured line so local/preview log collectors can
  // parse it without any analytics or persistent identity layer.
  console.info(JSON.stringify(record));
};

export const withOperationalLog = async <T>(
  command: OperationalCommand,
  operation: () => Promise<T>,
): Promise<T> => {
  const startedAt = Date.now();
  try {
    const result = await operation();
    logOperationalCommand(command, result, startedAt);
    return result;
  } catch {
    logOperationalCommand(
      command,
      { ok: false, error: { code: "SERVICE_UNAVAILABLE" } },
      startedAt,
    );
    throw new Error("Operational command failed");
  }
};
