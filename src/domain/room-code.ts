import { randomInt } from "node:crypto";

import { DomainError } from "./errors.js";
import { asRoomCode, type RoomCode } from "./types.js";

export const ROOM_CODE_LENGTH = 6;
/** No I, O, 0, or 1: codes remain uppercase and easy to read aloud/type. */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const randomIndex = (exclusiveUpperBound: number): number =>
  randomInt(0, exclusiveUpperBound);

export const normalizeRoomCode = (value: unknown): RoomCode => {
  if (typeof value !== "string") {
    throw new DomainError("INVALID_ROOM_CODE");
  }
  const normalized = value.trim().toUpperCase();
  if (
    normalized.length !== ROOM_CODE_LENGTH ||
    [...normalized].some((character) => !ROOM_CODE_ALPHABET.includes(character))
  ) {
    throw new DomainError("INVALID_ROOM_CODE");
  }
  return asRoomCode(normalized);
};

export interface RoomCodeGenerationOptions {
  readonly randomIndex?: (exclusiveUpperBound: number) => number;
  readonly maxAttempts?: number;
}

/** Server-side generation with a collision check on every candidate. */
export const generateRoomCode = (
  isTaken: (code: RoomCode) => boolean,
  options: RoomCodeGenerationOptions = {},
): RoomCode => {
  const pick = options.randomIndex ?? randomIndex;
  const maxAttempts = options.maxAttempts ?? 100;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let candidate = "";
    for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
      const characterIndex = pick(ROOM_CODE_ALPHABET.length);
      if (
        !Number.isInteger(characterIndex) ||
        characterIndex < 0 ||
        characterIndex >= ROOM_CODE_ALPHABET.length
      ) {
        throw new DomainError("SERVICE_UNAVAILABLE");
      }
      candidate += ROOM_CODE_ALPHABET[characterIndex];
    }
    const code = normalizeRoomCode(candidate);
    if (!isTaken(code)) {
      return code;
    }
  }
  throw new DomainError("SERVICE_UNAVAILABLE");
};

export interface RoomCodeLookupResult {
  readonly code: RoomCode;
  readonly found: boolean;
}

/** A discovery lookup intentionally returns no membership, answer, or authorization data. */
export const discoveryLookup = (
  code: unknown,
  lookup: (normalizedCode: RoomCode) => boolean,
): RoomCodeLookupResult => {
  const normalizedCode = normalizeRoomCode(code);
  return { code: normalizedCode, found: lookup(normalizedCode) };
};
