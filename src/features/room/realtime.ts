import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../lib/supabase/database.types";

export type RoomConnectionStatus = "online" | "reconnecting" | "offline";

export interface RoomRealtimeCallbacks {
  readonly onInvalidate: () => void;
  readonly onStatusChange: (status: string) => void;
  readonly onPresenceLeave: (playerId: string) => void;
}

export interface RoomRealtimeHandle {
  readonly channel: RealtimeChannel;
  readonly subscribe: () => RealtimeChannel;
  readonly publishInvalidation: () => Promise<"ok" | "error">;
  readonly trackConnectionStatus: (
    status: RoomConnectionStatus,
  ) => Promise<"ok" | "error">;
}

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
      },
    })
    .on("broadcast", { event: "room.invalidate" }, () => {
      callbacks.onInvalidate();
    })
    .on("presence", { event: "sync" }, () => {
      callbacks.onStatusChange("presence_sync");
    })
    .on("presence", { event: "join" }, () => {
      callbacks.onStatusChange("presence_join");
    })
    .on("presence", { event: "leave" }, (payload: unknown) => {
      callbacks.onStatusChange("presence_leave");
      if (
        typeof payload === "object" &&
        payload !== null &&
        "leftPresences" in payload &&
        Array.isArray(payload.leftPresences)
      ) {
        for (const presence of payload.leftPresences) {
          if (
            typeof presence === "object" &&
            presence !== null &&
            "playerId" in presence &&
            typeof presence.playerId === "string"
          ) {
            callbacks.onPresenceLeave(presence.playerId);
          }
        }
      }
    });

  return {
    channel,
    subscribe: () =>
      channel.subscribe((status) => {
        callbacks.onStatusChange(status);
      }),
    publishInvalidation: async () => {
      const result = await channel.send({
        type: "broadcast",
        event: "room.invalidate",
        payload: {},
      });
      return result === "ok" ? "ok" : "error";
    },
    trackConnectionStatus: async (status) => {
      const result = await channel.track({ status, playerId });
      return result === "ok" ? "ok" : "error";
    },
  };
};
