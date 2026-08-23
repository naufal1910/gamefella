export const DOMAIN_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ROOM_NOT_FOUND",
  "ROOM_FULL",
  "ROOM_EXPIRED",
  "ROOM_CLOSED",
  "GAME_ALREADY_STARTED",
  "NOT_ROOM_MEMBER",
  "NOT_HOST",
  "INVALID_STATE",
  "STALE_STATE",
  "CURRENT_ROUND_MISMATCH",
  "PLAYER_NAME_TAKEN",
  "PLAYER_ALREADY_IN_ROOM",
  "INVALID_PLAYER_NAME",
  "INVALID_CATEGORY",
  "INVALID_ROUND_COUNT",
  "MIN_PLAYERS_REQUIRED",
  "INVALID_ANSWER",
  "SUBMISSION_LOCKED",
  "ROUND_ALREADY_REVEALED",
  "LETTER_ALREADY_USED",
  "NO_ELIGIBLE_LETTER",
  "INVALID_ROOM_CODE",
  "IDEMPOTENCY_KEY_REUSED",
  "SESSION_LOST",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE",
  "INVALID_COMMAND",
  "NOT_IMPLEMENTED",
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export interface ClientSafeDomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

const ERROR_DETAILS: Record<
  DomainErrorCode,
  Omit<ClientSafeDomainError, "code">
> = {
  UNAUTHENTICATED: {
    message: "Your anonymous session is not available. Start or join again.",
    retryable: false,
  },
  ROOM_NOT_FOUND: {
    message: "That room could not be found.",
    retryable: false,
  },
  ROOM_FULL: { message: "That room is full.", retryable: false },
  ROOM_EXPIRED: {
    message: "That room has expired. Create or join another room.",
    retryable: false,
  },
  ROOM_CLOSED: { message: "That room is closed.", retryable: false },
  GAME_ALREADY_STARTED: {
    message: "This game has already started and cannot accept new players.",
    retryable: false,
  },
  NOT_ROOM_MEMBER: {
    message: "You are not a member of this room.",
    retryable: false,
  },
  NOT_HOST: { message: "Only the Game Master can do that.", retryable: false },
  INVALID_STATE: {
    message: "That action is not available right now.",
    retryable: false,
  },
  STALE_STATE: {
    message: "This screen is out of date. Refresh the room and try again.",
    retryable: true,
  },
  CURRENT_ROUND_MISMATCH: {
    message: "This command targets an old round. Refresh the room.",
    retryable: true,
  },
  PLAYER_NAME_TAKEN: {
    message: "That display name is already in use in this room.",
    retryable: false,
  },
  PLAYER_ALREADY_IN_ROOM: {
    message: "This anonymous session is already in the room.",
    retryable: false,
  },
  INVALID_PLAYER_NAME: {
    message: "Display name must be 1–20 characters.",
    retryable: false,
  },
  INVALID_CATEGORY: {
    message: "Categories must be unique and 1–30 characters.",
    retryable: false,
  },
  INVALID_ROUND_COUNT: {
    message: "Rounds must be between 1 and 10.",
    retryable: false,
  },
  MIN_PLAYERS_REQUIRED: {
    message: "At least two players are required to start.",
    retryable: false,
  },
  INVALID_ANSWER: {
    message: "Each answer must be plain text of at most 80 characters.",
    retryable: false,
  },
  SUBMISSION_LOCKED: {
    message: "This submission is already final or the round is revealed.",
    retryable: false,
  },
  ROUND_ALREADY_REVEALED: {
    message: "This round has already been revealed.",
    retryable: false,
  },
  LETTER_ALREADY_USED: {
    message: "That letter was already accepted in this game.",
    retryable: false,
  },
  NO_ELIGIBLE_LETTER: {
    message:
      "No eligible letter is available. Try again after configuration is refreshed.",
    retryable: true,
  },
  INVALID_ROOM_CODE: {
    message:
      "Room codes are six uppercase letters or numbers (excluding I, O, 0, and 1).",
    retryable: false,
  },
  IDEMPOTENCY_KEY_REUSED: {
    message: "That retry key was already used for a different command.",
    retryable: false,
  },
  SESSION_LOST: {
    message: "Your anonymous session was lost. Create or join a room again.",
    retryable: false,
  },
  RATE_LIMITED: {
    message: "Too many requests. Try again shortly.",
    retryable: true,
  },
  SERVICE_UNAVAILABLE: {
    message: "The game service is temporarily unavailable. Try again.",
    retryable: true,
  },
  INVALID_COMMAND: { message: "That command is invalid.", retryable: false },
  NOT_IMPLEMENTED: {
    message: "Game start will be available in the next milestone.",
    retryable: false,
  },
};

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly retryable: boolean;

  constructor(code: DomainErrorCode) {
    super(ERROR_DETAILS[code].message);
    this.name = "DomainError";
    this.code = code;
    this.retryable = ERROR_DETAILS[code].retryable;
  }

  toClientError(): ClientSafeDomainError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
  }
}

export const clientSafeError = (
  code: DomainErrorCode,
): ClientSafeDomainError => ({
  code,
  ...ERROR_DETAILS[code],
});

export const toClientSafeError = (error: unknown): ClientSafeDomainError => {
  if (error instanceof DomainError) {
    return error.toClientError();
  }
  return clientSafeError("SERVICE_UNAVAILABLE");
};
