import { randomUUID } from "node:crypto";

import {
  type AcceptLetterCommand,
  type AdvanceRevealCommand,
  type CreateRoomCommand,
  type JoinRoomCommand,
  type MvpCommand,
  type NextRoundCommand,
  type ReconnectSessionCommand,
  type ReshuffleLetterCommand,
  type RevealRoundCommand,
  type RoomScopedCommandBase,
  type StartGameCommand,
  type SubmitAnswerCommand,
  type UpdateDraftCommand,
  isMutationCommand,
} from "./commands.js";
import {
  MAX_PLAYERS,
  MINUTE_MS,
  MIN_PLAYERS_REQUIRED,
  resolveOperationalConfig,
  type OperationalConfig,
} from "./config.js";
import {
  DomainError,
  type ClientSafeDomainError,
  type DomainErrorCode,
  toClientSafeError,
} from "./errors.js";
import {
  chooseInitialLetter,
  chooseReshuffledLetter,
  PLAYABLE_LETTER_POOL,
  PLAYABLE_LETTER_POOL_VERSION,
  type RandomIndex,
  validatePlayablePool,
} from "./letters.js";
import { generateRoomCode, normalizeRoomCode } from "./room-code.js";
import { validateCreateRoomPayload } from "./room-validation.js";
import { calculateFrozenRoundScores } from "./scoring.js";
import { toSanitizedSnapshot, type SanitizedSnapshot } from "./snapshots.js";
import {
  normalizeAnswer,
  normalizeCategoryName,
  normalizePlayerName,
  validateAnswerValue,
  validateDisplayName,
} from "./text.js";
import {
  asCategoryId,
  asPlayerId,
  asRoomId,
  asRoundId,
  asSubmissionId,
  type AuthenticatedActor,
  type Category,
  type Player,
  type Room,
  type RoomDiscovery,
  type Round,
  type Submission,
} from "./types.js";
import type { RoomId } from "./types.js";

export interface ServiceOptions {
  readonly config?: Partial<OperationalConfig>;
  readonly clock?: () => Date;
  readonly idFactory?: () => string;
  readonly letterRandomIndex?: RandomIndex;
  readonly roomCodeRandomIndex?: (exclusiveUpperBound: number) => number;
  readonly playableLetterPool?: readonly string[];
  readonly playableLetterPoolVersion?: string;
}

export interface CommandReceipt {
  readonly actorAuthUserId: string;
  readonly idempotencyKey: string;
  readonly commandType: MvpCommand["type"];
  readonly roomId: RoomId | null;
  readonly committedVersion: number;
  readonly committedAt: string;
}

interface StoredReceipt {
  readonly receipt: CommandReceipt;
  readonly fingerprint: string;
  readonly snapshot: SanitizedSnapshot;
}

interface RateLimitBucket {
  windowStartedAt: number;
  attempts: number;
}

export interface CommandSuccess {
  readonly ok: true;
  readonly replayed: boolean;
  readonly receipt: CommandReceipt;
  readonly roomId: RoomId;
  readonly snapshot: SanitizedSnapshot;
}

export interface CommandFailure {
  readonly ok: false;
  readonly error: ClientSafeDomainError;
}

export type CommandOutcome = CommandSuccess | CommandFailure;

export interface PresenceSuccess {
  readonly ok: true;
  readonly roomId: RoomId;
}

export interface PresenceFailure {
  readonly ok: false;
  readonly error: ClientSafeDomainError;
}

export type PresenceOutcome = PresenceSuccess | PresenceFailure;

export interface CleanupResult {
  readonly markedExpiredRoomIds: readonly RoomId[];
  readonly deletedRoomIds: readonly RoomId[];
}

export interface SessionLostPath {
  readonly kind: "session_lost";
  readonly reason: "anonymous_identity_unavailable";
  readonly reattachByDisplayName: false;
  readonly nextActions: readonly ["room.create", "room.join"];
}

export const sessionLostPath = (): SessionLostPath => ({
  kind: "session_lost",
  reason: "anonymous_identity_unavailable",
  reattachByDisplayName: false,
  nextActions: ["room.create", "room.join"],
});

const clone = <T>(value: T): T => structuredClone(value);

const stableSerialize = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
    .join(",")}}`;
};

const commandFingerprint = (command: MvpCommand): string => {
  const actor = { authUserId: command.actor.authUserId };
  return stableSerialize({ ...command, actor });
};

const receiptKey = (command: MvpCommand): string =>
  `${command.actor.authUserId}\u0000${command.idempotencyKey}`;

const iso = (date: Date): string => new Date(date.getTime()).toISOString();

const COMMAND_TYPES: readonly MvpCommand["type"][] = [
  "room.create",
  "room.join",
  "game.start",
  "letter.reshuffle",
  "letter.accept",
  "answer.update_draft",
  "answer.submit",
  "round.reveal",
  "reveal.next_category",
  "round.next",
  "session.reconnect",
  "room.sync",
];

const currentRound = (room: Room): Round => {
  if (room.currentRoundNumber === null) {
    throw new DomainError("INVALID_STATE");
  }
  const round = room.rounds.find(
    (candidate) => candidate.roundNumber === room.currentRoundNumber,
  );
  if (round === undefined) {
    throw new DomainError("INVALID_STATE");
  }
  return round;
};

export class MvpGameService {
  readonly config: OperationalConfig;
  readonly poolVersion: string;
  readonly playableLetterPool: readonly string[];

  private readonly clock: () => Date;
  private readonly idFactory: () => string;
  private readonly letterRandomIndex: RandomIndex | undefined;
  private readonly roomCodeRandomIndex:
    ((exclusiveUpperBound: number) => number) | undefined;
  private readonly rooms = new Map<RoomId, Room>();
  private readonly roomIdsByCode = new Map<string, RoomId>();
  /** Receipts intentionally live outside room rows and survive expiry/deletion. */
  private readonly receipts = new Map<string, StoredReceipt>();
  /**
   * The in-memory service is the executable domain fixture. Production uses the
   * equivalent bounded SQL bucket in the M6 migration; retries are checked
   * against receipts before a bucket is charged.
   */
  private readonly rateLimitBuckets = new Map<string, RateLimitBucket>();

  constructor(options: ServiceOptions = {}) {
    this.config = resolveOperationalConfig(options.config);
    this.clock = options.clock ?? (() => new Date());
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.letterRandomIndex = options.letterRandomIndex;
    this.roomCodeRandomIndex = options.roomCodeRandomIndex;
    this.playableLetterPool =
      options.playableLetterPool ?? PLAYABLE_LETTER_POOL;
    this.poolVersion =
      options.playableLetterPoolVersion ?? PLAYABLE_LETTER_POOL_VERSION;
    validatePlayablePool(this.playableLetterPool, this.poolVersion);
  }

  execute(command: MvpCommand): CommandOutcome {
    try {
      this.validateEnvelope(command);
      const key = receiptKey(command);
      const fingerprint = commandFingerprint(command);
      const previous = isMutationCommand(command)
        ? this.receipts.get(key)
        : undefined;
      if (previous !== undefined) {
        if (previous.fingerprint !== fingerprint) {
          throw new DomainError("IDEMPOTENCY_KEY_REUSED");
        }
        return this.successFromReceipt(previous, true);
      }

      const rateLimit = this.rateLimitFor(command);
      const rateLimitCharged =
        rateLimit === null
          ? false
          : this.takeRateLimit(rateLimit.key, rateLimit.limit, this.now());
      if (rateLimit !== null && !rateLimitCharged) {
        throw new DomainError("RATE_LIMITED");
      }

      const result = this.dispatch(command);
      // Failed joins are intentionally counted, while a successful membership
      // creation does not consume the repeated-failure budget.
      if (command.type === "room.join" && rateLimit !== null) {
        this.releaseRateLimit(rateLimit.key, this.now());
      }
      const receipt: CommandReceipt = {
        actorAuthUserId: command.actor.authUserId,
        idempotencyKey: command.idempotencyKey,
        commandType: command.type,
        roomId: result.roomId,
        committedVersion: result.snapshot.room.version,
        committedAt: iso(this.now()),
      };
      const stored: StoredReceipt = {
        receipt,
        fingerprint,
        snapshot: clone(result.snapshot),
      };
      if (isMutationCommand(command)) {
        this.receipts.set(key, stored);
      }
      return {
        ok: true,
        replayed: false,
        receipt,
        roomId: result.roomId,
        snapshot: clone(result.snapshot),
      };
    } catch (error) {
      return { ok: false, error: toClientSafeError(error) };
    }
  }

  lookupRoomByCode(value: unknown): RoomDiscovery | undefined {
    try {
      const code = normalizeRoomCode(value);
      const roomId = this.roomIdsByCode.get(code);
      if (roomId === undefined) {
        return undefined;
      }
      const room = this.loadRoom(roomId);
      return {
        roomId: room.id,
        code: room.code,
        state: room.state,
        requiresAuthenticatedActor: true,
        isPassword: false,
      };
    } catch {
      return undefined;
    }
  }

  /** Test/contract inspection only: this is not a browser snapshot endpoint. */
  getAuthoritativeRoomForTest(roomId: RoomId): Room | undefined {
    const room = this.rooms.get(roomId);
    return room === undefined ? undefined : clone(room);
  }

  roomCountForTest(): number {
    return this.rooms.size;
  }

  receiptRetainedForTest(
    actorAuthUserId: string,
    idempotencyKey: string,
  ): boolean {
    return this.receipts.has(`${actorAuthUserId}\u0000${idempotencyKey}`);
  }

  disconnect(
    roomId: RoomId,
    actor: AuthenticatedActor,
    at: Date = this.now(),
  ): PresenceOutcome {
    try {
      this.assertAuthenticatedActor(actor);
      const result = this.mutateRoom(
        roomId,
        (room) => {
          const player = this.requireMember(room, actor.authUserId);
          if (room.state === "expired") {
            throw new DomainError("ROOM_EXPIRED");
          }
          if (room.state === "closed") {
            throw new DomainError("ROOM_CLOSED");
          }
          const now = iso(at);
          room.players = room.players.map((candidate) =>
            candidate.id === player.id
              ? {
                  ...candidate,
                  connectionStatus: "reconnecting",
                  lastSeenAt: now,
                  graceUntil: iso(
                    new Date(at.getTime() + this.config.reconnectGracePeriodMs),
                  ),
                }
              : candidate,
          );
          this.bumpPresence(room, at);
          return { ok: true as const, roomId: room.id };
        },
        at,
      );
      return result;
    } catch (error) {
      return { ok: false, error: toClientSafeError(error) };
    }
  }

  cleanupExpiredRooms(at: Date = this.now()): CleanupResult {
    const markedExpiredRoomIds: RoomId[] = [];
    const deletedRoomIds: RoomId[] = [];

    for (const [roomId, existing] of this.rooms) {
      const wasExpired = existing.state === "expired";
      const room = this.expireRoomIfDue(roomId, existing, at);
      const markedNow = !wasExpired && room.state === "expired";
      if (markedNow) {
        markedExpiredRoomIds.push(roomId);
      }

      if (
        !markedNow &&
        room.state === "expired" &&
        room.expiredAt !== null &&
        new Date(room.expiredAt).getTime() +
          this.config.cleanupSafetyBufferMs <=
          at.getTime()
      ) {
        // The expiry mark is persisted in `rooms` before this later deletion. Receipts are untouched.
        this.rooms.delete(roomId);
        this.roomIdsByCode.delete(String(room.code));
        deletedRoomIds.push(roomId);
      }
    }

    return { markedExpiredRoomIds, deletedRoomIds };
  }

  closeFinalRoom(roomId: RoomId, at: Date = this.now()): PresenceOutcome {
    try {
      const result = this.mutateRoom(
        roomId,
        (room) => {
          if (room.state !== "final_result") {
            throw new DomainError("INVALID_STATE");
          }
          room.state = "closed";
          this.bumpPresence(room, at);
          return { ok: true as const, roomId: room.id };
        },
        at,
      );
      return result;
    } catch (error) {
      return { ok: false, error: toClientSafeError(error) };
    }
  }

  private rateLimitFor(
    command: MvpCommand,
  ): { readonly key: string; readonly limit: number } | null {
    const actor = command.actor.authUserId;
    switch (command.type) {
      case "room.create":
        return {
          key: `${actor}\u0000room.create`,
          limit: this.config.rateLimits.roomCreatesPerActorPerMinute,
        };
      case "room.join":
        return {
          key: `${actor}\u0000room.join`,
          limit: this.config.rateLimits.joinAttemptsPerActorPerMinute,
        };
      case "game.start":
      case "letter.reshuffle":
      case "letter.accept":
      case "answer.update_draft":
      case "answer.submit":
      case "round.reveal":
      case "reveal.next_category":
      case "round.next":
        return {
          key: `${actor}\u0000game`,
          limit: this.config.rateLimits.gameCommandsPerActorPerMinute,
        };
      case "session.reconnect":
      case "room.sync":
        return null;
    }
  }

  private takeRateLimit(key: string, limit: number, at: Date): boolean {
    const timestamp = at.getTime();
    for (const [bucketKey, bucket] of this.rateLimitBuckets) {
      if (timestamp - bucket.windowStartedAt >= MINUTE_MS) {
        this.rateLimitBuckets.delete(bucketKey);
      }
    }
    const current = this.rateLimitBuckets.get(key);
    const bucket =
      current === undefined || timestamp - current.windowStartedAt >= MINUTE_MS
        ? { windowStartedAt: timestamp, attempts: 0 }
        : current;
    if (bucket.attempts >= limit) {
      this.rateLimitBuckets.set(key, bucket);
      return false;
    }
    bucket.attempts += 1;
    this.rateLimitBuckets.set(key, bucket);
    return true;
  }

  private releaseRateLimit(key: string, at: Date): void {
    const bucket = this.rateLimitBuckets.get(key);
    if (
      bucket === undefined ||
      at.getTime() - bucket.windowStartedAt >= MINUTE_MS
    ) {
      return;
    }
    bucket.attempts = Math.max(0, bucket.attempts - 1);
  }

  private dispatch(command: MvpCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    switch (command.type) {
      case "room.create":
        return this.createRoom(command);
      case "room.join":
        return this.joinRoom(command);
      case "game.start":
        return this.startGame(command);
      case "letter.reshuffle":
        return this.reshuffleLetter(command);
      case "letter.accept":
        return this.acceptLetter(command);
      case "answer.update_draft":
        return this.updateDraft(command);
      case "answer.submit":
        return this.submitAnswer(command);
      case "round.reveal":
        return this.revealRound(command);
      case "reveal.next_category":
        return this.advanceReveal(command);
      case "round.next":
        return this.nextRound(command);
      case "session.reconnect":
        return this.reconnectSession(command);
      case "room.sync":
        return this.syncRoom(command);
      default:
        throw new DomainError("INVALID_COMMAND");
    }
  }

  private createRoom(command: CreateRoomCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    this.assertAuthenticatedActor(command.actor);
    const payload = validateCreateRoomPayload(command.payload);
    const { displayName, totalRounds } = payload;

    const roomId = asRoomId(this.idFactory());
    const code = generateRoomCode(
      (candidate) => this.roomIdsByCode.has(String(candidate)),
      this.roomCodeRandomIndex === undefined
        ? {}
        : { randomIndex: this.roomCodeRandomIndex },
    );
    const now = this.now();
    const createdAt = iso(now);
    const categories: Category[] = [];
    for (const [sortOrder, name] of payload.categories.entries()) {
      categories.push({
        id: asCategoryId(this.idFactory()),
        roomId,
        name,
        normalizedName: normalizeCategoryName(name),
        sortOrder,
      });
    }

    const playerId = asPlayerId(this.idFactory());
    const room: Room = {
      id: roomId,
      code,
      gameType: "abc_five_basics",
      state: "lobby",
      hostPlayerId: playerId,
      totalRounds,
      currentRoundNumber: null,
      currentRevealIndex: null,
      version: 0,
      categories,
      players: [
        {
          id: playerId,
          roomId,
          authUserId: command.actor.authUserId,
          sessionId: command.actor.sessionId,
          displayName,
          normalizedName: normalizePlayerName(displayName),
          joinedOrder: 0,
          isHost: true,
          connectionStatus: "online",
          joinedAt: createdAt,
          lastSeenAt: createdAt,
          graceUntil: null,
          totalScore: 0,
        },
      ],
      rounds: [],
      acceptedLetters: [],
      poolVersion: this.poolVersion,
      createdAt,
      updatedAt: createdAt,
      lastMeaningfulActivityAt: createdAt,
      expiresAt: iso(new Date(now.getTime() + this.config.roomExpiryMs)),
      expiredAt: null,
    };
    this.rooms.set(roomId, room);
    this.roomIdsByCode.set(String(code), roomId);
    return { roomId, snapshot: toSanitizedSnapshot(room, playerId, now) };
  }

  private joinRoom(command: JoinRoomCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    this.assertAuthenticatedActor(command.actor);
    const code = normalizeRoomCode(command.payload.roomCode);
    const roomId = this.roomIdsByCode.get(String(code));
    if (roomId === undefined) {
      throw new DomainError("ROOM_NOT_FOUND");
    }
    return this.mutateRoom(roomId, (room) => {
      if (room.state === "expired") {
        throw new DomainError("ROOM_EXPIRED");
      }
      if (room.state === "closed") {
        throw new DomainError("ROOM_CLOSED");
      }
      if (room.state !== "lobby") {
        throw new DomainError("GAME_ALREADY_STARTED");
      }
      if (this.findPlayer(room, command.actor.authUserId) !== undefined) {
        throw new DomainError("PLAYER_ALREADY_IN_ROOM");
      }
      if (room.players.length >= MAX_PLAYERS) {
        throw new DomainError("ROOM_FULL");
      }
      const displayName = validateDisplayName(command.payload.displayName);
      const normalizedName = normalizePlayerName(displayName);
      if (
        room.players.some((player) => player.normalizedName === normalizedName)
      ) {
        throw new DomainError("PLAYER_NAME_TAKEN");
      }
      const now = this.now();
      const playerId = asPlayerId(this.idFactory());
      room.players = [
        ...room.players,
        {
          id: playerId,
          roomId,
          authUserId: command.actor.authUserId,
          sessionId: command.actor.sessionId,
          displayName,
          normalizedName,
          joinedOrder: room.players.length,
          isHost: false,
          connectionStatus: "online",
          joinedAt: iso(now),
          lastSeenAt: iso(now),
          graceUntil: null,
          totalScore: 0,
        },
      ];
      this.bumpMeaningfulActivity(room, now);
      return { roomId, snapshot: toSanitizedSnapshot(room, playerId, now) };
    });
  }

  private startGame(command: StartGameCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    const roomId = command.roomId;
    return this.mutateRoom(roomId, (room) => {
      const host = this.guardScoped(room, command, "lobby", true);
      if (command.currentRoundNumber !== 0) {
        throw new DomainError("CURRENT_ROUND_MISMATCH");
      }
      if (room.players.length < MIN_PLAYERS_REQUIRED) {
        throw new DomainError("MIN_PLAYERS_REQUIRED");
      }
      const now = this.now();
      const candidateLetter = chooseInitialLetter(
        room.acceptedLetters,
        { pool: this.playableLetterPool, poolVersion: this.poolVersion },
        this.letterRandomIndex,
      );
      const roundNumber = 1;
      const round: Round = {
        id: asRoundId(this.idFactory()),
        roomId,
        roundNumber,
        status: "letter_selection",
        candidateLetter,
        rejectedLetters: [],
        selectionCycle: 0,
        version: 0,
        lastCommandIdempotencyKey: String(command.idempotencyKey),
        acceptedLetter: null,
        currentRevealIndex: null,
        submissions: [],
        scoresFrozen: false,
        revealedAt: null,
        completedAt: null,
        categoryScores: {},
        playerScores: {},
      };
      room.rounds = [...room.rounds, round];
      room.state = "letter_selection";
      room.currentRoundNumber = roundNumber;
      room.currentRevealIndex = null;
      this.bumpMeaningfulActivity(room, now);
      return { roomId, snapshot: toSanitizedSnapshot(room, host.id, now) };
    });
  }

  private reshuffleLetter(command: ReshuffleLetterCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const host = this.guardScoped(room, command, "letter_selection", true);
      const round = currentRound(room);
      if (round.candidateLetter !== command.payload.expectedCandidateLetter) {
        throw new DomainError("STALE_STATE");
      }
      const next = chooseReshuffledLetter(
        {
          pool: this.playableLetterPool,
          poolVersion: this.poolVersion,
          acceptedLetters: room.acceptedLetters,
          temporarilyRejectedLetters: round.rejectedLetters,
          currentCandidate: round.candidateLetter,
        },
        this.letterRandomIndex,
      );
      const now = this.now();
      round.rejectedLetters = next.rejectedLetters;
      round.candidateLetter = next.candidateLetter;
      round.selectionCycle = (round.selectionCycle ?? 0) + 1;
      round.version = (round.version ?? 0) + 1;
      round.lastCommandIdempotencyKey = String(command.idempotencyKey);
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, host.id, now),
      };
    });
  }

  private acceptLetter(command: AcceptLetterCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const host = this.guardScoped(room, command, "letter_selection", true);
      const round = currentRound(room);
      if (round.candidateLetter !== command.payload.expectedCandidateLetter) {
        throw new DomainError("STALE_STATE");
      }
      if (room.acceptedLetters.includes(round.candidateLetter)) {
        throw new DomainError("LETTER_ALREADY_USED");
      }
      const now = this.now();
      round.acceptedLetter = round.candidateLetter;
      round.version = (round.version ?? 0) + 1;
      round.lastCommandIdempotencyKey = String(command.idempotencyKey);
      round.status = "answering";
      round.submissions = room.players.map((player) =>
        this.newSubmission(room, round, player.id, now),
      );
      room.acceptedLetters = [...room.acceptedLetters, round.candidateLetter];
      room.state = "answering";
      room.currentRevealIndex = null;
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, host.id, now),
      };
    });
  }

  private updateDraft(command: UpdateDraftCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const stateError: DomainErrorCode =
        room.state === "reveal" ||
        room.state === "round_result" ||
        room.state === "final_result"
          ? "SUBMISSION_LOCKED"
          : "INVALID_STATE";
      const player = this.guardScoped(
        room,
        command,
        "answering",
        false,
        stateError,
      );
      const round = currentRound(room);
      const submission = this.submissionForPlayer(round, player.id);
      if (submission.status === "submitted") {
        throw new DomainError("SUBMISSION_LOCKED");
      }
      if (
        command.payload === null ||
        typeof command.payload !== "object" ||
        Array.isArray(command.payload.answers) ||
        command.payload.answers === null ||
        typeof command.payload.answers !== "object"
      ) {
        throw new DomainError("INVALID_COMMAND");
      }
      const categoryById = new Map(
        room.categories.map((category) => [String(category.id), category]),
      );
      for (const [categoryId, value] of Object.entries(
        command.payload.answers,
      )) {
        const category = categoryById.get(categoryId);
        if (category === undefined) {
          throw new DomainError("INVALID_ANSWER");
        }
        const rawValue = validateAnswerValue(value);
        const answer = submission.answers.find(
          (candidate) => candidate.categoryId === category.id,
        );
        if (answer === undefined) {
          throw new DomainError("INVALID_STATE");
        }
        answer.rawValue = rawValue;
        answer.normalizedValue =
          rawValue.trim() === "" ? "" : normalizeAnswer(rawValue);
        answer.score = null;
      }
      const now = this.now();
      submission.updatedAt = iso(now);
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, player.id, now),
      };
    });
  }

  private submitAnswer(command: SubmitAnswerCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const stateError: DomainErrorCode =
        room.state === "reveal" ||
        room.state === "round_result" ||
        room.state === "final_result"
          ? "SUBMISSION_LOCKED"
          : "INVALID_STATE";
      const player = this.guardScoped(
        room,
        command,
        "answering",
        false,
        stateError,
      );
      const round = currentRound(room);
      const submission = this.submissionForPlayer(round, player.id);
      if (submission.status === "submitted") {
        throw new DomainError("SUBMISSION_LOCKED");
      }
      const now = this.now();
      submission.status = "submitted";
      submission.submittedAt = iso(now);
      submission.updatedAt = iso(now);
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, player.id, now),
      };
    });
  }

  private revealRound(command: RevealRoundCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const stateError: DomainErrorCode =
        room.state === "reveal" ||
        room.state === "round_result" ||
        room.state === "final_result"
          ? "ROUND_ALREADY_REVEALED"
          : "INVALID_STATE";
      const host = this.guardScoped(
        room,
        command,
        "answering",
        true,
        stateError,
      );
      const round = currentRound(room);
      if (round.scoresFrozen) {
        throw new DomainError("ROUND_ALREADY_REVEALED");
      }
      // The working aggregate is isolated by mutateRoom. Compute everything first,
      // then commit all score fields and the state transition as one effect.
      const frozen = calculateFrozenRoundScores(
        round,
        room.categories,
        room.players,
      );
      for (const submission of round.submissions) {
        for (const answer of submission.answers) {
          answer.score = frozen.answerScores[answer.id] ?? 0;
        }
      }
      round.categoryScores = frozen.categoryScores;
      round.playerScores = frozen.playerScores;
      round.scoresFrozen = true;
      round.revealedAt = iso(this.now());
      round.currentRevealIndex = 0;
      round.status = "reveal";
      round.version = (round.version ?? 0) + 1;
      round.lastCommandIdempotencyKey = String(command.idempotencyKey);
      for (const player of room.players) {
        player.totalScore += frozen.playerScores[String(player.id)] ?? 0;
      }
      room.state = "reveal";
      room.currentRevealIndex = 0;
      const now = this.now();
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, host.id, now),
      };
    });
  }

  private advanceReveal(command: AdvanceRevealCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const host = this.guardScoped(room, command, "reveal", true);
      const round = currentRound(room);
      if (!round.scoresFrozen || round.currentRevealIndex === null) {
        throw new DomainError("INVALID_STATE");
      }
      if (round.currentRevealIndex !== command.payload.expectedRevealIndex) {
        throw new DomainError("STALE_STATE");
      }
      const now = this.now();
      if (round.currentRevealIndex + 1 < room.categories.length) {
        round.currentRevealIndex += 1;
        round.version = (round.version ?? 0) + 1;
        round.lastCommandIdempotencyKey = String(command.idempotencyKey);
        room.currentRevealIndex = round.currentRevealIndex;
        this.bumpMeaningfulActivity(room, now);
        return {
          roomId: room.id,
          snapshot: toSanitizedSnapshot(room, host.id, now),
        };
      }

      round.status = "round_result";
      round.completedAt = iso(now);
      round.currentRevealIndex = null;
      round.version = (round.version ?? 0) + 1;
      round.lastCommandIdempotencyKey = String(command.idempotencyKey);
      room.state = "round_result";
      room.currentRevealIndex = null;
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, host.id, now),
      };
    });
  }

  private nextRound(command: NextRoundCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      const host = this.guardScoped(room, command, "round_result", true);
      const round = currentRound(room);
      const now = this.now();
      if (round.roundNumber >= room.totalRounds) {
        round.version = (round.version ?? 0) + 1;
        round.lastCommandIdempotencyKey = String(command.idempotencyKey);
        room.state = "final_result";
        room.currentRevealIndex = null;
        this.bumpMeaningfulActivity(room, now);
        return {
          roomId: room.id,
          snapshot: toSanitizedSnapshot(room, host.id, now),
        };
      }

      const nextRoundNumber = round.roundNumber + 1;
      const candidateLetter = chooseInitialLetter(
        room.acceptedLetters,
        { pool: this.playableLetterPool, poolVersion: this.poolVersion },
        this.letterRandomIndex,
      );
      const nextRound: Round = {
        id: asRoundId(this.idFactory()),
        roomId: room.id,
        roundNumber: nextRoundNumber,
        status: "letter_selection",
        candidateLetter,
        rejectedLetters: [],
        selectionCycle: 0,
        version: 0,
        lastCommandIdempotencyKey: String(command.idempotencyKey),
        acceptedLetter: null,
        currentRevealIndex: null,
        submissions: [],
        scoresFrozen: false,
        revealedAt: null,
        completedAt: null,
        categoryScores: {},
        playerScores: {},
      };
      room.rounds = [...room.rounds, nextRound];
      room.currentRoundNumber = nextRoundNumber;
      room.currentRevealIndex = null;
      room.state = "letter_selection";
      this.bumpMeaningfulActivity(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, host.id, now),
      };
    });
  }

  private reconnectSession(command: ReconnectSessionCommand): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    return this.mutateRoom(command.roomId, (room) => {
      this.assertAuthenticatedActor(command.actor);
      const player = this.findPlayer(room, command.actor.authUserId);
      if (player === undefined) {
        throw new DomainError("SESSION_LOST");
      }
      if (room.state === "expired") {
        throw new DomainError("ROOM_EXPIRED");
      }
      if (room.state === "closed") {
        throw new DomainError("ROOM_CLOSED");
      }
      const now = this.now();
      room.players = room.players.map((candidate) =>
        candidate.id === player.id
          ? {
              ...candidate,
              sessionId: command.actor.sessionId,
              connectionStatus: "online",
              lastSeenAt: iso(now),
              graceUntil: null,
            }
          : candidate,
      );
      this.bumpPresence(room, now);
      return {
        roomId: room.id,
        snapshot: toSanitizedSnapshot(room, player.id, now),
      };
    });
  }

  private syncRoom(command: MvpCommand & { readonly type: "room.sync" }): {
    readonly roomId: RoomId;
    readonly snapshot: SanitizedSnapshot;
  } {
    const room = this.loadRoom(command.roomId);
    this.assertAuthenticatedActor(command.actor);
    const player = this.findPlayer(room, command.actor.authUserId);
    if (player === undefined) {
      throw new DomainError("SESSION_LOST");
    }
    return {
      roomId: room.id,
      snapshot: toSanitizedSnapshot(room, player.id, this.now()),
    };
  }

  private newSubmission(
    room: Room,
    round: Round,
    playerId: Player["id"],
    createdAt: Date,
  ): Submission {
    const submissionId = asSubmissionId(this.idFactory());
    return {
      id: submissionId,
      roomId: room.id,
      roundId: round.id,
      playerId,
      status: "draft",
      answers: room.categories.map((category) => ({
        id: this.idFactory(),
        submissionId,
        categoryId: category.id,
        rawValue: "",
        normalizedValue: "",
        score: null,
      })),
      createdAt: iso(createdAt),
      updatedAt: iso(createdAt),
      submittedAt: null,
    };
  }

  private submissionForPlayer(
    round: Round,
    playerId: Player["id"],
  ): Submission {
    const submission = round.submissions.find(
      (candidate) => candidate.playerId === playerId,
    );
    if (submission === undefined) {
      throw new DomainError("INVALID_STATE");
    }
    return submission;
  }

  private guardScoped(
    room: Room,
    command: RoomScopedCommandBase,
    expectedState: Room["state"],
    hostOnly: boolean,
    stateError: DomainErrorCode = "INVALID_STATE",
  ): Player {
    this.assertAuthenticatedActor(command.actor);
    const player = this.requireMember(room, command.actor.authUserId);
    if (room.state === "expired") {
      throw new DomainError("ROOM_EXPIRED");
    }
    if (room.state === "closed") {
      throw new DomainError("ROOM_CLOSED");
    }
    if (hostOnly && player.id !== room.hostPlayerId) {
      throw new DomainError("NOT_HOST");
    }
    if (room.version !== command.expectedVersion) {
      throw new DomainError("STALE_STATE");
    }
    const lobbyStart =
      expectedState === "lobby" &&
      room.currentRoundNumber === null &&
      command.currentRoundNumber === 0;
    if (!lobbyStart && room.currentRoundNumber !== command.currentRoundNumber) {
      throw new DomainError("CURRENT_ROUND_MISMATCH");
    }
    if (room.state !== expectedState) {
      throw new DomainError(stateError);
    }
    return player;
  }

  private requireMember(room: Room, authUserId: string): Player {
    const player = this.findPlayer(room, authUserId);
    if (player === undefined) {
      throw new DomainError("NOT_ROOM_MEMBER");
    }
    return player;
  }

  private findPlayer(room: Room, authUserId: string): Player | undefined {
    return room.players.find((player) => player.authUserId === authUserId);
  }

  private mutateRoom<T>(
    roomId: RoomId,
    mutation: (room: Room) => T,
    at: Date = this.now(),
  ): T {
    const current = this.loadRoom(roomId, at);
    if (current.state === "expired") {
      throw new DomainError("ROOM_EXPIRED");
    }
    const working = clone(current);
    const result = mutation(working);
    this.rooms.set(roomId, working);
    return result;
  }

  private loadRoom(roomId: RoomId, at: Date = this.now()): Room {
    const room = this.rooms.get(roomId);
    if (room === undefined) {
      throw new DomainError("ROOM_NOT_FOUND");
    }
    return this.expireRoomIfDue(roomId, room, at);
  }

  private expireRoomIfDue(roomId: RoomId, room: Room, at: Date): Room {
    if (
      room.state === "expired" ||
      new Date(room.expiresAt).getTime() > at.getTime()
    ) {
      return room;
    }
    const expired = clone(room);
    expired.state = "expired";
    expired.expiredAt = iso(at);
    expired.updatedAt = iso(at);
    expired.version += 1;
    this.rooms.set(roomId, expired);
    return expired;
  }

  private successFromReceipt(
    receipt: StoredReceipt,
    replayed: boolean,
  ): CommandSuccess {
    if (receipt.receipt.roomId === null) {
      throw new DomainError("SERVICE_UNAVAILABLE");
    }
    return {
      ok: true,
      replayed,
      receipt: receipt.receipt,
      roomId: receipt.receipt.roomId,
      snapshot: clone(receipt.snapshot),
    };
  }

  private validateEnvelope(command: MvpCommand): void {
    if (
      command === null ||
      typeof command !== "object" ||
      command.actor === undefined ||
      command.actor === null ||
      typeof command.actor !== "object" ||
      !COMMAND_TYPES.includes(command.type) ||
      typeof command.payload !== "object" ||
      command.payload === null ||
      Array.isArray(command.payload) ||
      typeof command.idempotencyKey !== "string" ||
      command.idempotencyKey.trim().length === 0 ||
      command.idempotencyKey.length > 128
    ) {
      throw new DomainError("INVALID_COMMAND");
    }
    if (
      command.expectedVersion !== null &&
      (!Number.isInteger(command.expectedVersion) ||
        command.expectedVersion < 0)
    ) {
      throw new DomainError("INVALID_COMMAND");
    }
    if (
      command.currentRoundNumber !== null &&
      (!Number.isInteger(command.currentRoundNumber) ||
        command.currentRoundNumber < 0)
    ) {
      throw new DomainError("INVALID_COMMAND");
    }
  }

  private assertAuthenticatedActor(actor: AuthenticatedActor): void {
    if (
      actor === undefined ||
      typeof actor.authUserId !== "string" ||
      actor.authUserId.trim() === "" ||
      typeof actor.sessionId !== "string" ||
      actor.sessionId.trim() === ""
    ) {
      throw new DomainError("UNAUTHENTICATED");
    }
  }

  private bumpMeaningfulActivity(room: Room, at: Date): void {
    const timestamp = iso(at);
    room.version += 1;
    room.updatedAt = timestamp;
    room.lastMeaningfulActivityAt = timestamp;
    room.expiresAt = iso(new Date(at.getTime() + this.config.roomExpiryMs));
  }

  private bumpPresence(room: Room, at: Date): void {
    room.version += 1;
    room.updatedAt = iso(at);
  }

  private now(): Date {
    return new Date(this.clock().getTime());
  }
}
