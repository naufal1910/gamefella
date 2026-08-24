import { MAX_PLAYERS } from "./config.js";
import { buildLeaderboard, type LeaderboardInput } from "./leaderboard.js";
import { DomainError } from "./errors.js";
import type {
  Answer,
  Category,
  CategoryId,
  Player,
  PlayerId,
  Room,
  RoomId,
  Round,
  Submission,
} from "./types.js";

export interface SnapshotRoomHeader {
  readonly id: RoomId;
  readonly code: string;
  readonly state: Room["state"];
  readonly version: number;
  readonly totalRounds: number;
  readonly currentRoundNumber: number | null;
}

export interface SnapshotPlayer {
  readonly id: PlayerId;
  readonly displayName: string;
  readonly isHost: boolean;
  readonly joinedOrder: number;
  readonly connectionStatus: Player["connectionStatus"];
}

export interface SnapshotAnsweringPlayer extends SnapshotPlayer {
  readonly hasSubmitted: boolean;
}

export interface SnapshotCategory {
  readonly id: CategoryId;
  readonly name: string;
  readonly sortOrder: number;
}

export interface OwnAnswerSnapshot {
  readonly categoryId: CategoryId;
  readonly rawValue: string;
  readonly normalizedValue: string;
}

export interface OwnSubmissionSnapshot {
  readonly status: Submission["status"];
  readonly answers: readonly OwnAnswerSnapshot[];
}

interface SnapshotBase {
  readonly room: SnapshotRoomHeader;
}

export interface LobbySnapshot extends SnapshotBase {
  readonly state: "lobby";
  readonly players: readonly SnapshotPlayer[];
  readonly playerCount: number;
  readonly maxPlayers: typeof MAX_PLAYERS;
  readonly categories: readonly SnapshotCategory[];
}

export interface LetterSelectionSnapshot extends SnapshotBase {
  readonly state: "letter_selection";
  readonly players: readonly SnapshotPlayer[];
  readonly categories: readonly SnapshotCategory[];
  readonly currentRound: {
    readonly roundNumber: number;
    readonly candidateLetter: string;
    readonly acceptedLetter: null;
    /** Rejections are scoped to this selection cycle and reset next round. */
    readonly selectionCycle: number;
    readonly version: number;
  };
  readonly currentRevealIndex: null;
}

export interface AnsweringSnapshot extends SnapshotBase {
  readonly state: "answering";
  readonly players: readonly SnapshotAnsweringPlayer[];
  readonly categories: readonly SnapshotCategory[];
  readonly currentRound: {
    readonly roundNumber: number;
    readonly acceptedLetter: string;
  };
  readonly ownSubmission: OwnSubmissionSnapshot;
  readonly currentRevealIndex: null;
}

export interface AnswerGroupSnapshot {
  readonly displayValue: string;
  readonly normalizedValue: string;
  readonly playerIds: readonly PlayerId[];
  readonly count: number;
  readonly score: 50 | 100;
}

export interface CategoryScoreSnapshot {
  readonly playerId: PlayerId;
  readonly score: number;
}

export interface RevealSnapshot extends SnapshotBase {
  readonly state: "reveal";
  readonly players: readonly SnapshotPlayer[];
  readonly currentRound: {
    readonly roundNumber: number;
    readonly acceptedLetter: string;
  };
  /** Always zero-based: 0 is the first category in the configured order. */
  readonly currentRevealIndex: number;
  readonly currentCategory: {
    readonly id: CategoryId;
    readonly name: string;
    readonly sortOrder: number;
    readonly index: number;
  };
  /** Only the current category is disclosed. */
  readonly groups: readonly AnswerGroupSnapshot[];
  /** Only the current category's frozen scores are disclosed. */
  readonly categoryScores: readonly CategoryScoreSnapshot[];
}

export interface RoundScoreSnapshot {
  readonly playerId: PlayerId;
  readonly displayName: string;
  readonly score: number;
}

export interface RoundResultSnapshot extends SnapshotBase {
  readonly state: "round_result";
  readonly players: readonly SnapshotPlayer[];
  readonly currentRound: {
    readonly roundNumber: number;
    readonly acceptedLetter: string;
  };
  readonly roundScores: readonly RoundScoreSnapshot[];
  readonly leaderboard: readonly ReturnType<typeof buildLeaderboard>[number][];
  readonly currentRevealIndex: null;
}

export interface FinalResultSnapshot extends SnapshotBase {
  readonly state: "final_result";
  readonly players: readonly SnapshotPlayer[];
  readonly leaderboard: readonly ReturnType<typeof buildLeaderboard>[number][];
  readonly currentRevealIndex: null;
}

export interface TerminalSnapshot extends SnapshotBase {
  readonly state: "closed" | "expired";
  readonly players: readonly SnapshotPlayer[];
  readonly currentRevealIndex: null;
}

export type SanitizedSnapshot =
  | LobbySnapshot
  | LetterSelectionSnapshot
  | AnsweringSnapshot
  | RevealSnapshot
  | RoundResultSnapshot
  | FinalResultSnapshot
  | TerminalSnapshot;

const categorySnapshot = (category: Category): SnapshotCategory => ({
  id: category.id,
  name: category.name,
  sortOrder: category.sortOrder,
});

const roomHeader = (room: Room): SnapshotRoomHeader => ({
  id: room.id,
  code: room.code,
  state: room.state,
  version: room.version,
  totalRounds: room.totalRounds,
  currentRoundNumber: room.currentRoundNumber,
});

const effectiveConnectionStatus = (
  player: Player,
  now: Date,
): Player["connectionStatus"] => {
  if (
    player.connectionStatus === "reconnecting" &&
    player.graceUntil !== null &&
    new Date(player.graceUntil).getTime() <= now.getTime()
  ) {
    return "offline";
  }
  return player.connectionStatus;
};

const playerSnapshot = (player: Player, now: Date): SnapshotPlayer => ({
  id: player.id,
  displayName: player.displayName,
  isHost: player.isHost,
  joinedOrder: player.joinedOrder,
  connectionStatus: effectiveConnectionStatus(player, now),
});

const answeringPlayerSnapshot = (
  player: Player,
  submission: Submission,
  now: Date,
): SnapshotAnsweringPlayer => ({
  ...playerSnapshot(player, now),
  hasSubmitted: submission.status === "submitted",
});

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

const ownSubmission = (
  round: Round,
  actorPlayerId: PlayerId,
): OwnSubmissionSnapshot => {
  const submission = round.submissions.find(
    (candidate) => candidate.playerId === actorPlayerId,
  );
  if (submission === undefined) {
    throw new DomainError("NOT_ROOM_MEMBER");
  }
  return {
    status: submission.status,
    answers: submission.answers.map((answer) => ({
      categoryId: answer.categoryId,
      rawValue: answer.rawValue,
      normalizedValue: answer.normalizedValue,
    })),
  };
};

const currentCategory = (
  room: Room,
  round: Round,
): { category: Category; index: number } => {
  if (round.currentRevealIndex === null) {
    throw new DomainError("INVALID_STATE");
  }
  const category = room.categories[round.currentRevealIndex];
  if (category === undefined) {
    throw new DomainError("INVALID_STATE");
  }
  return { category, index: round.currentRevealIndex };
};

const answerForCategory = (
  submission: Submission,
  categoryId: CategoryId,
): Answer => {
  const answer = submission.answers.find(
    (candidate) => candidate.categoryId === categoryId,
  );
  if (answer === undefined) {
    throw new DomainError("INVALID_STATE");
  }
  return answer;
};

const revealGroups = (
  round: Round,
  category: Category,
  players: readonly Player[],
): AnswerGroupSnapshot[] => {
  const groups = new Map<
    string,
    { displayValue: string; playerIds: PlayerId[] }
  >();
  const joinedOrder = new Map(
    players.map((player) => [String(player.id), player.joinedOrder]),
  );
  const orderedSubmissions = [...round.submissions].sort(
    (left, right) =>
      (joinedOrder.get(String(left.playerId)) ?? Number.MAX_SAFE_INTEGER) -
        (joinedOrder.get(String(right.playerId)) ?? Number.MAX_SAFE_INTEGER) ||
      (String(left.playerId) < String(right.playerId)
        ? -1
        : String(left.playerId) > String(right.playerId)
          ? 1
          : 0),
  );
  for (const submission of orderedSubmissions) {
    if (submission.status !== "submitted") {
      continue;
    }
    const answer = answerForCategory(submission, category.id);
    if (answer.normalizedValue === "") {
      continue;
    }
    const group = groups.get(answer.normalizedValue);
    if (group === undefined) {
      groups.set(answer.normalizedValue, {
        displayValue: answer.rawValue,
        playerIds: [submission.playerId],
      });
    } else {
      const currentPlayerOrder =
        joinedOrder.get(String(submission.playerId)) ?? Number.MAX_SAFE_INTEGER;
      const firstPlayerId = group.playerIds[0];
      const firstPlayerOrder =
        firstPlayerId === undefined
          ? Number.MAX_SAFE_INTEGER
          : (joinedOrder.get(String(firstPlayerId)) ?? Number.MAX_SAFE_INTEGER);
      if (
        currentPlayerOrder < firstPlayerOrder ||
        (currentPlayerOrder === firstPlayerOrder &&
          String(submission.playerId) < String(firstPlayerId))
      ) {
        group.displayValue = answer.rawValue;
      }
      group.playerIds.push(submission.playerId);
    }
  }

  return [...groups.entries()]
    .sort(([, left], [, right]) => {
      const leftPlayerId = left.playerIds[0];
      const rightPlayerId = right.playerIds[0];
      return (
        (joinedOrder.get(String(leftPlayerId)) ?? Number.MAX_SAFE_INTEGER) -
          (joinedOrder.get(String(rightPlayerId)) ?? Number.MAX_SAFE_INTEGER) ||
        (String(leftPlayerId) < String(rightPlayerId)
          ? -1
          : String(leftPlayerId) > String(rightPlayerId)
            ? 1
            : 0)
      );
    })
    .map(([normalizedValue, group]) => ({
      displayValue: group.displayValue,
      normalizedValue,
      playerIds: [...group.playerIds].sort(
        (left, right) =>
          (joinedOrder.get(String(left)) ?? Number.MAX_SAFE_INTEGER) -
            (joinedOrder.get(String(right)) ?? Number.MAX_SAFE_INTEGER) ||
          (String(left) < String(right)
            ? -1
            : String(left) > String(right)
              ? 1
              : 0),
      ),
      count: group.playerIds.length,
      score: group.playerIds.length > 1 ? 100 : 50,
    }));
};

const roundScoreSnapshots = (room: Room, round: Round): RoundScoreSnapshot[] =>
  room.players.map((player) => ({
    playerId: player.id,
    displayName: player.displayName,
    score: round.playerScores[String(player.id)] ?? 0,
  }));

const totalLeaderboard = (room: Room) =>
  buildLeaderboard(
    room.players.map<LeaderboardInput>((player) => ({
      playerId: player.id,
      displayName: player.displayName,
      joinedOrder: player.joinedOrder,
      totalScore: player.totalScore,
    })),
  );

export const toSanitizedSnapshot = (
  room: Room,
  actorPlayerId: PlayerId,
  now: Date = new Date(),
): SanitizedSnapshot => {
  const header = roomHeader(room);
  const players = room.players.map((player) => playerSnapshot(player, now));

  switch (room.state) {
    case "lobby":
      return {
        room: header,
        state: "lobby",
        players,
        playerCount: players.length,
        maxPlayers: MAX_PLAYERS,
        categories: room.categories.map(categorySnapshot),
      };
    case "letter_selection": {
      const round = currentRound(room);
      return {
        room: header,
        state: "letter_selection",
        players,
        categories: room.categories.map(categorySnapshot),
        currentRound: {
          roundNumber: round.roundNumber,
          candidateLetter: round.candidateLetter,
          acceptedLetter: null,
          selectionCycle: round.selectionCycle ?? 0,
          version: round.version ?? 0,
        },
        currentRevealIndex: null,
      };
    }
    case "answering": {
      const round = currentRound(room);
      return {
        room: header,
        state: "answering",
        players: room.players.map((player) => {
          const submission = round.submissions.find(
            (candidate) => candidate.playerId === player.id,
          );
          if (submission === undefined) {
            throw new DomainError("INVALID_STATE");
          }
          return answeringPlayerSnapshot(player, submission, now);
        }),
        categories: room.categories.map(categorySnapshot),
        currentRound: {
          roundNumber: round.roundNumber,
          acceptedLetter: round.acceptedLetter ?? "",
        },
        ownSubmission: ownSubmission(round, actorPlayerId),
        currentRevealIndex: null,
      };
    }
    case "reveal": {
      const round = currentRound(room);
      const { category, index } = currentCategory(room, round);
      const scores = round.categoryScores[String(category.id)] ?? {};
      return {
        room: header,
        state: "reveal",
        players,
        currentRound: {
          roundNumber: round.roundNumber,
          acceptedLetter: round.acceptedLetter ?? "",
        },
        currentRevealIndex: index,
        currentCategory: {
          id: category.id,
          name: category.name,
          sortOrder: category.sortOrder,
          index,
        },
        groups: revealGroups(round, category, room.players),
        categoryScores: room.players.map((player) => ({
          playerId: player.id,
          score: scores[String(player.id)] ?? 0,
        })),
      };
    }
    case "round_result": {
      const round = currentRound(room);
      return {
        room: header,
        state: "round_result",
        players,
        currentRound: {
          roundNumber: round.roundNumber,
          acceptedLetter: round.acceptedLetter ?? "",
        },
        roundScores: roundScoreSnapshots(room, round),
        leaderboard: totalLeaderboard(room),
        currentRevealIndex: null,
      };
    }
    case "final_result":
      return {
        room: header,
        state: "final_result",
        players,
        leaderboard: totalLeaderboard(room),
        currentRevealIndex: null,
      };
    case "closed":
    case "expired":
      return {
        room: header,
        state: room.state,
        players,
        currentRevealIndex: null,
      };
  }
};
