import type { RealtimeChannel } from "@supabase/supabase-js";

import { createPrivilegedSupabaseClient } from "../../lib/supabase/server";
import { departedPresencePlayers } from "./presence-state";

type Observer = {
  readonly channel: RealtimeChannel;
  previousPlayerIds: Set<string> | null;
};

const observers = new Map<string, Observer>();

export const ensureRoomPresenceObserver = (roomId: string): void => {
  if (observers.has(roomId)) {
    return;
  }
  const client = createPrivilegedSupabaseClient();
  const observer: Observer = {
    channel: client.channel(`room:${roomId}`, { config: { private: true } }),
    previousPlayerIds: null,
  };
  observers.set(roomId, observer);
  observer.channel
    .on("presence", { event: "sync" }, () => {
      const currentPlayerIds = new Set(
        Object.values(observer.channel.presenceState()).flatMap((entries) =>
          entries.flatMap((entry) =>
            typeof entry.playerId === "string" ? [entry.playerId] : [],
          ),
        ),
      );
      if (observer.previousPlayerIds !== null) {
        const departedPlayerIds = departedPresencePlayers(
          observer.previousPlayerIds,
          currentPlayerIds,
        );
        if (departedPlayerIds.length > 0) {
          void client.rpc("room_reconcile_departures", {
            target_room_id: roomId,
            departed_player_ids: departedPlayerIds,
          });
        }
      }
      observer.previousPlayerIds = currentPlayerIds;
    })
    .subscribe((status) => {
      if (
        status === "CHANNEL_ERROR" ||
        status === "TIMED_OUT" ||
        status === "CLOSED"
      ) {
        observer.previousPlayerIds = null;
      }
    });
};
