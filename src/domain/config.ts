export const MIN_ROUNDS = 1;
export const MAX_ROUNDS = 10;
export const DEFAULT_ROUNDS = 3;
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 8;
export const DEFAULT_CATEGORIES = Object.freeze(["Buah", "Hewan", "Negara"]);
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS_REQUIRED = 2;
export const MAX_ANSWER_LENGTH = 80;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export interface RateLimitConfig {
  readonly roomCreatesPerActorPerMinute: number;
  readonly joinAttemptsPerActorPerMinute: number;
  readonly gameCommandsPerActorPerMinute: number;
  readonly anonymousSessionsPerIpPerMinute: number;
}

export interface OperationalConfig {
  /** Presence/session grace protects an active browser reconnecting after a short drop. */
  readonly reconnectGracePeriodMs: number;
  /** Product policy: temporary rooms expire 24 hours after meaningful activity. */
  readonly roomExpiryMs: number;
  /** Cleanup scheduler cadence; the production job runs once per day. */
  readonly cleanupIntervalMs: number;
  /** Extra retention after expiry so an expiry mark is observable before deletion. */
  readonly cleanupSafetyBufferMs: number;
  /** Default nearest-region choice for the Bahasa Indonesia first playtest audience. */
  readonly supabaseRegion: string;
  /** A distinct Supabase project/config must be selected per environment. */
  readonly supabaseEnvironment: "local" | "preview" | "staging" | "production";
  readonly rateLimits: RateLimitConfig;
}

export const DEFAULT_OPERATIONAL_CONFIG: OperationalConfig = Object.freeze({
  reconnectGracePeriodMs: 5 * MINUTE_MS,
  roomExpiryMs: DAY_MS,
  cleanupIntervalMs: DAY_MS,
  cleanupSafetyBufferMs: HOUR_MS,
  supabaseRegion: "ap-southeast-1",
  supabaseEnvironment: "local",
  rateLimits: Object.freeze({
    roomCreatesPerActorPerMinute: 3,
    joinAttemptsPerActorPerMinute: 10,
    gameCommandsPerActorPerMinute: 120,
    anonymousSessionsPerIpPerMinute: 5,
  }),
});

export const resolveOperationalConfig = (
  overrides: Partial<OperationalConfig> = {},
): OperationalConfig => {
  const config: OperationalConfig = {
    ...DEFAULT_OPERATIONAL_CONFIG,
    ...overrides,
    rateLimits: {
      ...DEFAULT_OPERATIONAL_CONFIG.rateLimits,
      ...(overrides.rateLimits ?? {}),
    },
  };

  if (
    config.reconnectGracePeriodMs <= 0 ||
    config.roomExpiryMs <= 0 ||
    config.cleanupIntervalMs <= 0 ||
    config.cleanupSafetyBufferMs <= 0 ||
    config.cleanupSafetyBufferMs >= config.roomExpiryMs
  ) {
    throw new Error("Invalid operational timing configuration");
  }

  for (const value of Object.values(config.rateLimits)) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error("Invalid operational rate-limit configuration");
    }
  }

  return config;
};
