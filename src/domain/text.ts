import { MAX_ANSWER_LENGTH } from "./config";
import { DomainError } from "./errors";

export const characterCount = (value: string): number => [...value].length;

export const truncateCharacters = (value: string, maximum: number): string =>
  [...value].slice(0, maximum).join("");

/** MVP normalization is deliberately mechanical; it does not validate meaning. */
export const normalizeText = (value: string): string =>
  value.trim().toLocaleLowerCase("id-ID").replace(/\s+/gu, " ");

export const normalizeAnswer = normalizeText;
export const normalizePlayerName = normalizeText;
export const normalizeCategoryName = normalizeText;

export const validateDisplayName = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new DomainError("INVALID_PLAYER_NAME");
  }

  const trimmed = value.trim();
  const length = characterCount(trimmed);
  if (length < 1 || length > 20) {
    throw new DomainError("INVALID_PLAYER_NAME");
  }
  return trimmed;
};

export const validateCategoryName = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new DomainError("INVALID_CATEGORY");
  }

  const trimmed = value.trim();
  const length = characterCount(trimmed);
  if (length < 1 || length > 30) {
    throw new DomainError("INVALID_CATEGORY");
  }
  return trimmed;
};

export const validateAnswerValue = (value: unknown): string => {
  if (typeof value !== "string" || characterCount(value) > MAX_ANSWER_LENGTH) {
    throw new DomainError("INVALID_ANSWER");
  }
  return value;
};
