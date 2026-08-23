export const departedPresencePlayers = (
  previousPlayerIds: ReadonlySet<string>,
  currentPlayerIds: ReadonlySet<string>,
): string[] =>
  [...previousPlayerIds].filter((playerId) => !currentPlayerIds.has(playerId));
