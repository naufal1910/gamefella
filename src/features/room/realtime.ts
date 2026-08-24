import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../lib/supabase/database.types";

export type RoomConnectionStatus = "online" | "reconnecting" | "offline";

export interface RoomInvalidation {
  /** Null means the sender did not have a trusted snapshot version. */
  readonly version: number | null;
}

export interface RoomRealtimeCallbacks {
  readonly onInvalidate: (event: RoomInvalidation) => void;
  readonly onStatusChange: (status: string) => void;
  readonly onPresenceLeave: () => void;
}

export interface RoomRealtimeHandle {
  readonly channel: RealtimeChannel;
  readonly subscribe: () => RealtimeChannel;
  readonly publishInvalidation: (version?: number) => Promise<"ok" | "error">;
  readonly trackConnectionStatus: (
    status: RoomConnectionStatus,
  ) => Promise<"ok" | "error">;
}

export interface RealtimeAttemptGuard {
  readonly begin: () => number;
  readonly invalidate: () => void;
  readonly isCurrent: (attempt: number) => boolean;
}

export const createRealtimeAttemptGuard = (): RealtimeAttemptGuard => {
  let generation = 0;
  return {
    begin: () => {
      generation += 1;
      return generation;
    },
    invalidate: () => {
      generation += 1;
    },
    isCurrent: (attempt) => attempt === generation,
  };
};

export interface RealtimeRecoveryBackoff {
  readonly nextDelay: () => number;
  readonly reset: () => void;
}

export const createRealtimeRecoveryBackoff = (): RealtimeRecoveryBackoff => {
  let delay = 500;
  return {
    nextDelay: () => {
      const current = delay;
      delay = Math.min(delay * 2, 10_000);
      return current;
    },
    reset: () => {
      delay = 500;
    },
  };
};

/**
 * Broadcast only asks a client to call the authoritative room.sync seam.
 * Presence only communicates connection status. Neither channel carries game
 * state, answer content, scores, or authority fields.
 */
export const createRoomRealtimeHandle = (
  client: SupabaseClient<Database>,
  roomId: string,
  playerId: string,
  callbacks: RoomRealtimeCallbacks,
): RoomRealtimeHandle => {
  const channel = client
    .channel(`room:${roomId}`, {
      config: {
        broadcast: { self: false },
        presence: { key: roomId },
        private: true,
      },
    })
    .on("broadcast", { event: "room.invalidate" }, (payload) => {
      const value =
        typeof payload === "object" && payload !== null
          ? (payload as { readonly payload?: unknown }).payload
          : null;
      const version =
        typeof value === "object" && value !== null
          ? (value as { readonly version?: unknown }).version
          : undefined;
      callbacks.onInvalidate({
        version:
          typeof version === "number" &&
          Number.isInteger(version) &&
          version >= 0
            ? version
            : null,
      });
    })
    .on("presence", { event: "sync" }, () => {
      callbacks.onStatusChange("presence_sync");
    })
    .on("presence", { event: "join" }, () => {
      callbacks.onStatusChange("presence_join");
    })
    .on("presence", { event: "leave" }, () => {
      callbacks.onStatusChange("presence_leave");
      callbacks.onPresenceLeave();
    });

  return {
    channel,
    subscribe: () =>
      channel.subscribe((status) => {
        callbacks.onStatusChange(status);
      }),
    publishInvalidation: async (version?: number) => {
      const payload =
        version === undefined
          ? {}
          : {
              version:
                Number.isInteger(version) && version >= 0 ? version : null,
            };
      try {
        const result = await channel.send({
          type: "broadcast",
          event: "room.invalidate",
          payload,
        });
        return result === "ok" ? "ok" : "error";
      } catch {
        return "error";
      }
    },
    trackConnectionStatus: async (status) => {
      try {
        const result = await channel.track({ status, playerId });
        return result === "ok" ? "ok" : "error";
      } catch {
        return "error";
      }
    },
  };
};
