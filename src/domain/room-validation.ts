import {
  DEFAULT_CATEGORIES,
  DEFAULT_ROUNDS,
  MAX_CATEGORIES,
  MAX_ROUNDS,
  MIN_CATEGORIES,
  MIN_ROUNDS,
} from "./config";
import { DomainError } from "./errors";
import type { CreateRoomPayload } from "./commands";
import {
  normalizeCategoryName,
  validateCategoryName,
  validateDisplayName,
} from "./text";

export interface ValidatedCreateRoomPayload {
  readonly displayName: string;
  readonly totalRounds: number;
  readonly categories: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Applies the launch defaults and validates the complete room configuration at
 * the command boundary. The returned names remain display text; only their
 * comparison keys are normalized.
 */
export const validateCreateRoomPayload = (
  payload: CreateRoomPayload | unknown,
): ValidatedCreateRoomPayload => {
  if (!isRecord(payload)) {
    throw new DomainError("INVALID_COMMAND");
  }

  const displayName = validateDisplayName(payload.displayName);
  const totalRounds =
    payload.totalRounds === undefined ? DEFAULT_ROUNDS : payload.totalRounds;
  if (
    typeof totalRounds !== "number" ||
    !Number.isInteger(totalRounds) ||
    totalRounds < MIN_ROUNDS ||
    totalRounds > MAX_ROUNDS
  ) {
    throw new DomainError("INVALID_ROUND_COUNT");
  }

  const rawCategories =
    payload.categories === undefined ? DEFAULT_CATEGORIES : payload.categories;
  if (!Array.isArray(rawCategories)) {
    throw new DomainError("INVALID_CATEGORY");
  }
  if (
    rawCategories.length < MIN_CATEGORIES ||
    rawCategories.length > MAX_CATEGORIES
  ) {
    throw new DomainError("INVALID_CATEGORY");
  }

  const categories: string[] = [];
  const normalizedNames = new Set<string>();
  for (const value of rawCategories) {
    const name = validateCategoryName(value);
    const normalizedName = normalizeCategoryName(name);
    if (normalizedNames.has(normalizedName)) {
      throw new DomainError("INVALID_CATEGORY");
    }
    normalizedNames.add(normalizedName);
    categories.push(name);
  }

  return { displayName, totalRounds, categories };
};
