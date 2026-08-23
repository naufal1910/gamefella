import { randomInt } from "node:crypto";

import { DomainError } from "./errors.js";

export const PLAYABLE_LETTER_POOL_VERSION = "abc-5-dasar-v1" as const;

/**
 * Curated MVP pool: the 23 standard Latin letters except Q, X, and Z.
 * The version is part of room state so a future pool cannot silently alter a game.
 */
export const PLAYABLE_LETTER_POOL = Object.freeze(
  "ABCDEFGHIJKLMNOPRSTUVWY".split(""),
);

export type RandomIndex = (exclusiveUpperBound: number) => number;

const secureRandomIndex: RandomIndex = (exclusiveUpperBound) =>
  randomInt(0, exclusiveUpperBound);

export const validatePlayablePool = (
  pool: readonly string[] = PLAYABLE_LETTER_POOL,
  version: string = PLAYABLE_LETTER_POOL_VERSION,
): void => {
  if (version !== PLAYABLE_LETTER_POOL_VERSION || pool.length < 10) {
    throw new DomainError("NO_ELIGIBLE_LETTER");
  }

  const unique = new Set(pool);
  if (
    unique.size !== pool.length ||
    pool.some((letter) => !/^[A-Z]$/u.test(letter)) ||
    pool.some((letter) => ["Q", "X", "Z"].includes(letter))
  ) {
    throw new DomainError("NO_ELIGIBLE_LETTER");
  }
};

export interface LetterAvailabilityInput {
  readonly pool?: readonly string[];
  readonly poolVersion?: string;
  readonly acceptedLetters: readonly string[];
  readonly temporarilyRejectedLetters?: readonly string[];
  readonly currentCandidate?: string | null;
}

export const availableLetters = ({
  pool = PLAYABLE_LETTER_POOL,
  poolVersion = PLAYABLE_LETTER_POOL_VERSION,
  acceptedLetters,
  temporarilyRejectedLetters = [],
  currentCandidate = null,
}: LetterAvailabilityInput): string[] => {
  validatePlayablePool(pool, poolVersion);
  const unavailable = new Set([
    ...acceptedLetters,
    ...temporarilyRejectedLetters,
    ...(currentCandidate === null ? [] : [currentCandidate]),
  ]);
  return pool.filter((letter) => !unavailable.has(letter));
};

export const chooseLetter = (
  candidates: readonly string[],
  randomIndex: RandomIndex = secureRandomIndex,
): string => {
  if (candidates.length === 0) {
    throw new DomainError("NO_ELIGIBLE_LETTER");
  }
  const index = randomIndex(candidates.length);
  if (!Number.isInteger(index) || index < 0 || index >= candidates.length) {
    throw new DomainError("SERVICE_UNAVAILABLE");
  }
  return candidates[index] as string;
};

export const chooseInitialLetter = (
  acceptedLetters: readonly string[],
  options: Omit<
    LetterAvailabilityInput,
    "acceptedLetters" | "currentCandidate" | "temporarilyRejectedLetters"
  > = {},
  randomIndex: RandomIndex = secureRandomIndex,
): string =>
  chooseLetter(
    availableLetters({
      ...options,
      acceptedLetters,
      temporarilyRejectedLetters: [],
      currentCandidate: null,
    }),
    randomIndex,
  );

export const chooseReshuffledLetter = (
  input: LetterAvailabilityInput & {
    readonly currentCandidate: string;
    readonly temporarilyRejectedLetters: readonly string[];
  },
  randomIndex: RandomIndex = secureRandomIndex,
): { readonly candidateLetter: string; readonly rejectedLetters: string[] } => {
  const candidates = availableLetters(input);
  // All calculations happen before returning the new selection. Callers can leave
  // their aggregate untouched when this throws, which is the empty-pool contract.
  const candidateLetter = chooseLetter(candidates, randomIndex);
  return {
    candidateLetter,
    rejectedLetters: [
      ...input.temporarilyRejectedLetters,
      input.currentCandidate,
    ],
  };
};
