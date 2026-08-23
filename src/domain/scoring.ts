import type { Category, Player, Round } from "./types.js";

export interface FrozenRoundScores {
  readonly categoryScores: Record<string, Record<string, number>>;
  readonly playerScores: Record<string, number>;
  readonly answerScores: Record<string, number>;
}

/** Server-authoritative 100/50/0 scoring; the input round is never mutated. */
export const calculateFrozenRoundScores = (
  round: Round,
  categories: readonly Category[],
  players: readonly Player[],
): FrozenRoundScores => {
  const categoryScores: Record<string, Record<string, number>> = {};
  const playerScores: Record<string, number> = Object.fromEntries(
    players.map((player) => [String(player.id), 0]),
  );
  const answerScores: Record<string, number> = {};

  for (const category of categories) {
    const counts = new Map<string, number>();
    for (const submission of round.submissions) {
      if (submission.status !== "submitted") {
        continue;
      }
      const answer = submission.answers.find(
        (candidate) => candidate.categoryId === category.id,
      );
      if (answer !== undefined && answer.normalizedValue !== "") {
        counts.set(
          answer.normalizedValue,
          (counts.get(answer.normalizedValue) ?? 0) + 1,
        );
      }
    }

    const scoresForCategory: Record<string, number> = {};
    for (const player of players) {
      scoresForCategory[String(player.id)] = 0;
    }

    for (const submission of round.submissions) {
      const answer = submission.answers.find(
        (candidate) => candidate.categoryId === category.id,
      );
      let score = 0;
      if (
        submission.status === "submitted" &&
        answer !== undefined &&
        answer.normalizedValue !== ""
      ) {
        score = (counts.get(answer.normalizedValue) ?? 0) >= 2 ? 100 : 50;
      }
      scoresForCategory[String(submission.playerId)] = score;
      if (answer !== undefined) {
        answerScores[answer.id] = score;
      }
      playerScores[String(submission.playerId)] =
        (playerScores[String(submission.playerId)] ?? 0) + score;
    }

    categoryScores[String(category.id)] = scoresForCategory;
  }

  return { categoryScores, playerScores, answerScores };
};
