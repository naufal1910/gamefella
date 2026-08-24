import type { RoomSyncResponse } from "./sync.js";

export type RoomMutationFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface RoomMutationRequestOptions {
  readonly url: string;
  readonly body: unknown;
  /** A room id enables an authoritative check after an uncertain transport. */
  readonly roomId?: string;
  readonly resync?: (roomId: string) => Promise<RoomSyncResponse | null>;
  readonly recover?: (signal: AbortSignal) => Promise<unknown | null>;
  readonly timeoutMs?: number;
  readonly fetchImpl?: RoomMutationFetch;
}

export interface RoomMutationRequestResult {
  readonly data: unknown;
  readonly retriedAfterUncertainty: boolean;
}

export const DEFAULT_ROOM_COMMAND_TIMEOUT_MS = 10_000;

const requestOnce = async (
  options: RoomMutationRequestOptions,
  fetchImpl: RoomMutationFetch,
): Promise<unknown> => {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_ROOM_COMMAND_TIMEOUT_MS;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(options.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
    const data = (await response.json()) as unknown;
    if (response.status >= 500) {
      throw new Error("uncertain service response");
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Send a command once. If the transport is uncertain, first ask the database
 * for a sanitized snapshot and only then retry the same idempotency key. The
 * helper never interprets realtime payloads or fabricates a mutation result.
 */
export const requestRoomMutation = async (
  options: RoomMutationRequestOptions,
): Promise<RoomMutationRequestResult> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    return {
      data: await requestOnce(options, fetchImpl),
      retriedAfterUncertainty: false,
    };
  } catch (firstError) {
    if (options.recover !== undefined) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? DEFAULT_ROOM_COMMAND_TIMEOUT_MS,
      );
      const recovered = await options
        .recover(controller.signal)
        .catch(() => null)
        .finally(() => clearTimeout(timeout));
      if (recovered !== null) {
        return { data: recovered, retriedAfterUncertainty: false };
      }
    } else if (options.roomId !== undefined && options.resync !== undefined) {
      await options.resync(options.roomId).catch(() => null);
    } else {
      throw firstError;
    }
    try {
      return {
        data: await requestOnce(options, fetchImpl),
        retriedAfterUncertainty: true,
      };
    } catch {
      throw firstError;
    }
  }
};
