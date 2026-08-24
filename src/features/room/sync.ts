import { MAX_PLAYERS } from "../../domain/config";
import type {
  AuthenticatedActor,
  CategoryId,
  IdempotencyKey,
  LeaderboardEntry,
  PlayerId,
  RoomId,
} from "../../domain/types";
import {
  DOMAIN_ERROR_CODES,
  clientSafeError,
  type ClientSafeDomainError,
  type DomainErrorCode,
} from "../../domain/errors";
import type {
  AnswerGroupSnapshot,
  AnsweringSnapshot,
  CategoryScoreSnapshot,
  FinalResultSnapshot,
  LetterSelectionSnapshot,
  LobbySnapshot,
  OwnAnswerSnapshot,
  OwnSubmissionSnapshot,
  RevealSnapshot,
  RoundResultSnapshot,
  RoundScoreSnapshot,
  SanitizedSnapshot,
  SnapshotAnsweringPlayer,
  SnapshotCategory,
  SnapshotPlayer,
  TerminalSnapshot,
} from "../../domain/snapshots";
import type { ServerSupabaseClient } from "../../lib/supabase/server";

export interface RoomSyncCommand {
  readonly type: "room.sync";
  readonly actor: AuthenticatedActor;
  readonly idempotencyKey: IdempotencyKey;
  readonly roomId: RoomId;
  readonly currentRoundNumber: number | null;
}

export type RoomSyncResponse =
  | { readonly ok: true; readonly kind: "not_found"; readonly snapshot: null }
  | {
      readonly ok: true;
      readonly kind: "snapshot";
      readonly snapshot: SanitizedSnapshot;
      /** The authenticated caller's membership id, when the provider returns it. */
      readonly actorPlayerId?: PlayerId | null;
    }
  | { readonly ok: false; readonly error: ClientSafeDomainError };

type RecordValue = Record<string, unknown>;

const asRecord = (value: unknown): RecordValue | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as RecordValue;
};

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asInteger = (value: unknown, minimum = 0): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= minimum
    ? value
    : null;

const asBoolean = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : null;

const asNullableInteger = (value: unknown): number | null | undefined => {
  if (value === null) {
    return null;
  }
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
};

const asId = (value: unknown): string | null => {
  const result = asString(value);
  return result === null ? null : result;
};

const asState = (value: unknown): SanitizedSnapshot["state"] | null => {
  if (
    value === "lobby" ||
    value === "letter_selection" ||
    value === "answering" ||
    value === "reveal" ||
    value === "round_result" ||
    value === "final_result" ||
    value === "closed" ||
    value === "expired"
  ) {
    return value;
  }
  return null;
};

const asConnectionStatus = (
  value: unknown,
): SnapshotPlayer["connectionStatus"] | null => {
  if (value === "online" || value === "reconnecting" || value === "offline") {
    return value;
  }
  return null;
};

const asSubmissionStatus = (
  value: unknown,
): OwnSubmissionSnapshot["status"] | null => {
  if (value === "draft" || value === "submitted") {
    return value;
  }
  return null;
};

const parseRoom = (value: unknown) => {
  const room = asRecord(value);
  if (room === null) {
    return null;
  }
  const id = asId(room.id);
  const code = asString(room.code);
  const state = asState(room.state);
  const version = asInteger(room.version);
  const totalRounds = asInteger(room.totalRounds, 1);
  const currentRoundNumber = asNullableInteger(room.currentRoundNumber);
  if (
    id === null ||
    code === null ||
    state === null ||
    version === null ||
    totalRounds === null ||
    currentRoundNumber === undefined
  ) {
    return null;
  }
  return {
    id,
    code,
    state,
    version,
    totalRounds,
    currentRoundNumber,
  };
};

const parsePlayers = (value: unknown): SnapshotPlayer[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const players: SnapshotPlayer[] = [];
  for (const candidate of value) {
    const player = asRecord(candidate);
    if (player === null) {
      return null;
    }
    const id = asId(player.id);
    const displayName = asString(player.displayName);
    const isHost = asBoolean(player.isHost);
    const joinedOrder = asInteger(player.joinedOrder);
    const connectionStatus = asConnectionStatus(player.connectionStatus);
    if (
      id === null ||
      displayName === null ||
      isHost === null ||
      joinedOrder === null ||
      connectionStatus === null
    ) {
      return null;
    }
    players.push({
      id: id as PlayerId,
      displayName,
      isHost,
      joinedOrder,
      connectionStatus,
    });
  }
  return players;
};

const parseAnsweringPlayers = (
  value: unknown,
): SnapshotAnsweringPlayer[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const players: SnapshotAnsweringPlayer[] = [];
  for (const candidate of value) {
    const player = asRecord(candidate);
    if (player === null) {
      return null;
    }
    const base = parsePlayers([player]);
    const hasSubmitted = asBoolean(player.hasSubmitted);
    if (base === null || base[0] === undefined || hasSubmitted === null) {
      return null;
    }
    players.push({ ...base[0], hasSubmitted });
  }
  return players;
};

const parseCategories = (value: unknown): SnapshotCategory[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const categories: SnapshotCategory[] = [];
  for (const candidate of value) {
    const category = asRecord(candidate);
    if (category === null) {
      return null;
    }
    const id = asId(category.id);
    const name = asString(category.name);
    const sortOrder = asInteger(category.sortOrder);
    if (id === null || name === null || sortOrder === null) {
      return null;
    }
    categories.push({ id: id as CategoryId, name, sortOrder });
  }
  return categories;
};

const parseRoundHeader = (value: unknown) => {
  const round = asRecord(value);
  if (round === null) {
    return null;
  }
  const roundNumber = asInteger(round.roundNumber, 1);
  const acceptedLetter = asString(round.acceptedLetter);
  if (roundNumber === null || acceptedLetter === null) {
    return null;
  }
  return { roundNumber, acceptedLetter };
};

const parseOwnSubmission = (value: unknown): OwnSubmissionSnapshot | null => {
  const submission = asRecord(value);
  if (submission === null || !Array.isArray(submission.answers)) {
    return null;
  }
  const status = asSubmissionStatus(submission.status);
  if (status === null) {
    return null;
  }
  const answers: OwnAnswerSnapshot[] = [];
  for (const candidate of submission.answers) {
    const answer = asRecord(candidate);
    if (answer === null) {
      return null;
    }
    const categoryId = asId(answer.categoryId);
    const rawValue =
      typeof answer.rawValue === "string" ? answer.rawValue : null;
    const normalizedValue =
      typeof answer.normalizedValue === "string"
        ? answer.normalizedValue
        : null;
    if (categoryId === null || rawValue === null || normalizedValue === null) {
      return null;
    }
    answers.push({
      categoryId: categoryId as CategoryId,
      rawValue,
      normalizedValue,
    });
  }
  return { status, answers };
};

const parseGroups = (value: unknown): AnswerGroupSnapshot[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const groups: AnswerGroupSnapshot[] = [];
  for (const candidate of value) {
    const group = asRecord(candidate);
    if (group === null) {
      return null;
    }
    const displayValue = asString(group.displayValue);
    const normalizedValue = asString(group.normalizedValue);
    const rawPlayerIds = Array.isArray(group.playerIds)
      ? group.playerIds.map(asId)
      : null;
    const count = asInteger(group.count, 1);
    const score =
      group.score === 50 || group.score === 100 ? group.score : null;
    if (
      displayValue === null ||
      normalizedValue === null ||
      rawPlayerIds === null ||
      rawPlayerIds.some((id) => id === null) ||
      count === null ||
      score === null
    ) {
      return null;
    }
    groups.push({
      displayValue,
      normalizedValue,
      playerIds: rawPlayerIds.map((id) => id as PlayerId),
      count,
      score,
    });
  }
  return groups;
};

const parseCategoryScores = (
  value: unknown,
): CategoryScoreSnapshot[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const scores: CategoryScoreSnapshot[] = [];
  for (const candidate of value) {
    const score = asRecord(candidate);
    if (score === null) {
      return null;
    }
    const playerId = asId(score.playerId);
    const points = asInteger(score.score);
    if (playerId === null || points === null) {
      return null;
    }
    scores.push({ playerId: playerId as PlayerId, score: points });
  }
  return scores;
};

const parseRoundScores = (value: unknown): RoundScoreSnapshot[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const scores: RoundScoreSnapshot[] = [];
  for (const candidate of value) {
    const score = asRecord(candidate);
    if (score === null) {
      return null;
    }
    const playerId = asId(score.playerId);
    const displayName = asString(score.displayName);
    const points = asInteger(score.score);
    if (playerId === null || displayName === null || points === null) {
      return null;
    }
    scores.push({ playerId: playerId as PlayerId, displayName, score: points });
  }
  return scores;
};

const parseLeaderboard = (
  value: unknown,
): RoundResultSnapshot["leaderboard"] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries: LeaderboardEntry[] = [];
  for (const candidate of value) {
    const entry = asRecord(candidate);
    if (entry === null) {
      return null;
    }
    const playerId = asId(entry.playerId);
    const displayName = asString(entry.displayName);
    const totalScore = asInteger(entry.totalScore);
    const rank = asInteger(entry.rank, 1);
    const tied = asBoolean(entry.tied);
    const label = asString(entry.label);
    if (
      playerId === null ||
      displayName === null ||
      totalScore === null ||
      rank === null ||
      tied === null ||
      label === null
    ) {
      return null;
    }
    entries.push({
      playerId: playerId as PlayerId,
      displayName,
      totalScore,
      rank,
      tied,
      label,
    });
  }
  return entries;
};

export const parseSanitizedSnapshot = (
  value: unknown,
): SanitizedSnapshot | null => {
  const payload = asRecord(value);
  if (payload === null) {
    return null;
  }
  const room = parseRoom(payload.room);
  if (room === null) {
    return null;
  }
  const base = {
    room: {
      id: room.id as RoomId,
      code: room.code,
      state: room.state,
      version: room.version,
      totalRounds: room.totalRounds,
      currentRoundNumber: room.currentRoundNumber,
    },
  };

  switch (room.state) {
    case "lobby": {
      const players = parsePlayers(payload.players);
      const categories = parseCategories(payload.categories);
      const playerCount =
        payload.playerCount === undefined
          ? (players?.length ?? null)
          : asInteger(payload.playerCount);
      const maxPlayers =
        payload.maxPlayers === undefined
          ? MAX_PLAYERS
          : asInteger(payload.maxPlayers);
      return players === null ||
        categories === null ||
        playerCount === null ||
        maxPlayers !== MAX_PLAYERS ||
        playerCount !== players.length
        ? null
        : ({
            ...base,
            state: "lobby",
            players,
            playerCount,
            maxPlayers: MAX_PLAYERS,
            categories,
          } satisfies LobbySnapshot);
    }
    case "letter_selection": {
      const players = parsePlayers(payload.players);
      const categories = parseCategories(payload.categories);
      const currentRound = asRecord(payload.currentRound);
      const roundNumber =
        currentRound === null ? null : asInteger(currentRound.roundNumber, 1);
      const candidateLetter =
        currentRound === null ? null : asString(currentRound.candidateLetter);
      const selectionCycle =
        currentRound === null || currentRound.selectionCycle === undefined
          ? 0
          : asInteger(currentRound.selectionCycle);
      const roundVersion =
        currentRound === null || currentRound.version === undefined
          ? 0
          : asInteger(currentRound.version);
      if (
        players === null ||
        categories === null ||
        currentRound === null ||
        roundNumber === null ||
        candidateLetter === null ||
        selectionCycle === null ||
        roundVersion === null ||
        payload.currentRevealIndex !== null
      ) {
        return null;
      }
      return {
        ...base,
        state: "letter_selection",
        players,
        categories,
        currentRound: {
          roundNumber,
          candidateLetter,
          acceptedLetter: null,
          selectionCycle,
          version: roundVersion,
        },
        currentRevealIndex: null,
      } satisfies LetterSelectionSnapshot;
    }
    case "answering": {
      const players = parseAnsweringPlayers(payload.players);
      const categories = parseCategories(payload.categories);
      const currentRound = parseRoundHeader(payload.currentRound);
      const ownSubmission = parseOwnSubmission(payload.ownSubmission);
      if (
        players === null ||
        categories === null ||
        currentRound === null ||
        ownSubmission === null ||
        payload.currentRevealIndex !== null
      ) {
        return null;
      }
      return {
        ...base,
        state: "answering",
        players,
        categories,
        currentRound,
        ownSubmission,
        currentRevealIndex: null,
      } satisfies AnsweringSnapshot;
    }
    case "reveal": {
      const players = parsePlayers(payload.players);
      const currentRound = parseRoundHeader(payload.currentRound);
      const currentCategoryValue = asRecord(payload.currentCategory);
      const currentRevealIndex = asInteger(payload.currentRevealIndex);
      const groups = parseGroups(payload.groups);
      const categoryScores = parseCategoryScores(payload.categoryScores);
      if (
        players === null ||
        currentRound === null ||
        currentCategoryValue === null ||
        currentRevealIndex === null ||
        groups === null ||
        categoryScores === null
      ) {
        return null;
      }
      const id = asId(currentCategoryValue.id);
      const name = asString(currentCategoryValue.name);
      const sortOrder = asInteger(currentCategoryValue.sortOrder);
      const index = asInteger(currentCategoryValue.index);
      if (
        id === null ||
        name === null ||
        sortOrder === null ||
        index === null
      ) {
        return null;
      }
      return {
        ...base,
        state: "reveal",
        players,
        currentRound,
        currentRevealIndex,
        currentCategory: {
          id: id as CategoryId,
          name,
          sortOrder,
          index,
        },
        groups,
        categoryScores,
      } satisfies RevealSnapshot;
    }
    case "round_result": {
      const players = parsePlayers(payload.players);
      const currentRound = parseRoundHeader(payload.currentRound);
      const roundScores = parseRoundScores(payload.roundScores);
      const leaderboard = parseLeaderboard(payload.leaderboard);
      if (
        players === null ||
        currentRound === null ||
        roundScores === null ||
        leaderboard === null ||
        payload.currentRevealIndex !== null
      ) {
        return null;
      }
      return {
        ...base,
        state: "round_result",
        players,
        currentRound,
        roundScores,
        leaderboard,
        currentRevealIndex: null,
      } satisfies RoundResultSnapshot;
    }
    case "final_result": {
      const players = parsePlayers(payload.players);
      const leaderboard = parseLeaderboard(payload.leaderboard);
      if (
        players === null ||
        leaderboard === null ||
        payload.currentRevealIndex !== null
      ) {
        return null;
      }
      return {
        ...base,
        state: "final_result",
        players,
        leaderboard,
        currentRevealIndex: null,
      } satisfies FinalResultSnapshot;
    }
    case "closed":
    case "expired": {
      const players = parsePlayers(payload.players);
      if (players === null || payload.currentRevealIndex !== null) {
        return null;
      }
      return {
        ...base,
        state: room.state,
        players,
        currentRevealIndex: null,
      } satisfies TerminalSnapshot;
    }
  }
};

const notFound = (): RoomSyncResponse => ({
  ok: true,
  kind: "not_found",
  snapshot: null,
});

const actorPlayerIdFrom = (
  response: RecordValue,
): PlayerId | null | undefined => {
  if (response.actorPlayerId === undefined) {
    return undefined;
  }
  if (response.actorPlayerId === null) {
    return null;
  }
  return typeof response.actorPlayerId === "string" &&
    isUuid(response.actorPlayerId)
    ? (response.actorPlayerId as PlayerId)
    : null;
};

export const parseRoomSyncResponse = (value: unknown): RoomSyncResponse => {
  const response = asRecord(value);
  if (response?.ok === false) {
    const error = asRecord(response.error);
    const code = error?.code;
    return {
      ok: false,
      error:
        typeof code === "string" &&
        (DOMAIN_ERROR_CODES as readonly string[]).includes(code)
          ? clientSafeError(code as DomainErrorCode)
          : clientSafeError("SERVICE_UNAVAILABLE"),
    };
  }
  if (response?.ok !== true) {
    return unavailable();
  }
  if (response.kind === "not_found") {
    return notFound();
  }
  const snapshot = parseSanitizedSnapshot(response.snapshot);
  if (snapshot === null) {
    return unavailable();
  }
  const actorPlayerId = actorPlayerIdFrom(response);
  return actorPlayerId === null && response.actorPlayerId !== null
    ? unavailable()
    : actorPlayerId === undefined
      ? { ok: true, kind: "snapshot", snapshot }
      : { ok: true, kind: "snapshot", snapshot, actorPlayerId };
};

const invalidCommand = (): RoomSyncResponse => ({
  ok: false,
  error: clientSafeError("INVALID_COMMAND"),
});

const unavailable = (): RoomSyncResponse => ({
  ok: false,
  error: clientSafeError("SERVICE_UNAVAILABLE"),
});

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );

export const executeRoomSync = async (
  client: Pick<ServerSupabaseClient, "rpc">,
  command: RoomSyncCommand,
): Promise<RoomSyncResponse> => {
  if (
    command.type !== "room.sync" ||
    command.actor.authUserId.trim() === "" ||
    command.actor.sessionId.trim() === "" ||
    command.idempotencyKey.trim() === "" ||
    command.idempotencyKey.length > 128 ||
    !isUuid(String(command.roomId)) ||
    (command.currentRoundNumber !== null &&
      (!Number.isInteger(command.currentRoundNumber) ||
        command.currentRoundNumber < 0))
  ) {
    return invalidCommand();
  }

  try {
    const { data, error } = await client.rpc("room_sync", {
      target_room_id: String(command.roomId),
    });
    if (error !== null || data === null) {
      return error === null ? notFound() : unavailable();
    }
    const response = asRecord(data);
    if (response?.kind === "not_found") {
      return notFound();
    }
    const snapshot = parseSanitizedSnapshot(response?.snapshot ?? data);
    if (snapshot === null) {
      return unavailable();
    }
    const actorPlayerId =
      response === null ? undefined : actorPlayerIdFrom(response);
    return actorPlayerId === null && response?.actorPlayerId !== null
      ? unavailable()
      : actorPlayerId === undefined
        ? { ok: true, kind: "snapshot", snapshot }
        : { ok: true, kind: "snapshot", snapshot, actorPlayerId };
  } catch {
    return unavailable();
  }
};
