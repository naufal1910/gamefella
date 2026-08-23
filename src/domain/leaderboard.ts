import type { LeaderboardEntry, Player, PlayerId } from "./types.js";

export interface LeaderboardInput {
  readonly playerId: PlayerId;
  readonly displayName: string;
  readonly joinedOrder: number;
  readonly totalScore: number;
}

/** Descending score, then immutable room join order, then id as a final total-order guard. */
export const buildLeaderboard = (
  players: readonly LeaderboardInput[],
): LeaderboardEntry[] => {
  const ordered = [...players].sort(
    (left, right) =>
      right.totalScore - left.totalScore ||
      left.joinedOrder - right.joinedOrder ||
      String(left.playerId).localeCompare(String(right.playerId)),
  );

  return ordered.map((player, index) => {
    const tied = ordered.some(
      (other) =>
        other.playerId !== player.playerId &&
        other.totalScore === player.totalScore,
    );
    return {
      playerId: player.playerId,
      displayName: player.displayName,
      totalScore: player.totalScore,
      rank: index + 1,
      tied,
      label: tied ? `Tied — ${player.totalScore}` : `${player.totalScore}`,
    };
  });
};

export const leaderboardForPlayers = (
  players: readonly Player[],
): LeaderboardEntry[] =>
  buildLeaderboard(
    players.map((player) => ({
      playerId: player.id,
      displayName: player.displayName,
      joinedOrder: player.joinedOrder,
      totalScore: player.totalScore,
    })),
  );
