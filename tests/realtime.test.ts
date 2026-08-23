import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { createRoomRealtimeHandle } from "../src/features/room/realtime";
import type { Database } from "../src/lib/supabase/database.types";

const makeChannel = () => {
  const handlers = new Map<string, (payload: unknown) => void>();
  const channel = {
    on: vi.fn(function on(
      type: string,
      filter: { event: string },
      callback: (payload: unknown) => void,
    ) {
      handlers.set(`${type}:${filter.event}`, callback);
      return channel;
    }),
    subscribe: vi.fn((callback: (status: string) => void) => {
      callback("SUBSCRIBED");
      return channel;
    }),
    send: vi.fn(async () => "ok" as const),
    track: vi.fn(async () => "ok" as const),
  };
  return { channel, handlers };
};

describe("room realtime boundary", () => {
  it("uses broadcast for invalidation and presence for connection status", async () => {
    const { channel, handlers } = makeChannel();
    const client = {
      channel: vi.fn(() => channel),
    } as unknown as SupabaseClient<Database>;
    const statuses: string[] = [];
    const onInvalidate = vi.fn();
    const onPresenceLeave = vi.fn();
    const handle = createRoomRealtimeHandle(client, "room-1", "player-1", {
      onInvalidate,
      onStatusChange: (status) => statuses.push(status),
      onPresenceLeave,
    });

    handle.subscribe();
    expect(client.channel).toHaveBeenCalledWith("room:room-1", {
      config: {
        broadcast: { self: false },
        presence: { key: "room-1" },
      },
    });
    expect(statuses).toEqual(["SUBSCRIBED"]);

    await expect(handle.publishInvalidation()).resolves.toBe("ok");
    expect(channel.send).toHaveBeenCalledWith({
      type: "broadcast",
      event: "room.invalidate",
      payload: {},
    });
    await expect(handle.trackConnectionStatus("reconnecting")).resolves.toBe(
      "ok",
    );
    expect(channel.track).toHaveBeenCalledWith({
      status: "reconnecting",
      playerId: "player-1",
    });
    handlers.get("presence:leave")?.({
      leftPresences: [{ playerId: "player-2" }],
    });
    expect(onPresenceLeave).toHaveBeenCalledWith("player-2");
    expect(onInvalidate).not.toHaveBeenCalled();
  });
});
