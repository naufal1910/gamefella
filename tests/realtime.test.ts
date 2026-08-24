import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  createRealtimeAttemptGuard,
  createRealtimeRecoveryBackoff,
  createRoomRealtimeHandle,
} from "../src/features/room/realtime";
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
  it("caps recovery delay and resets after subscription", () => {
    const backoff = createRealtimeRecoveryBackoff();
    expect([
      backoff.nextDelay(),
      backoff.nextDelay(),
      backoff.nextDelay(),
    ]).toEqual([500, 1_000, 2_000]);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      backoff.nextDelay();
    }
    expect(backoff.nextDelay()).toBe(10_000);
    backoff.reset();
    expect(backoff.nextDelay()).toBe(500);
  });

  it("rejects stale asynchronous channel attempts", () => {
    const guard = createRealtimeAttemptGuard();
    const subscribed = guard.begin();
    expect(guard.isCurrent(subscribed)).toBe(true);
    guard.invalidate();
    expect(guard.isCurrent(subscribed)).toBe(false);
    const recovery = guard.begin();
    expect(guard.isCurrent(recovery)).toBe(true);
  });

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
        private: true,
      },
    });
    expect(statuses).toEqual(["SUBSCRIBED"]);

    await expect(handle.publishInvalidation()).resolves.toBe("ok");
    expect(channel.send).toHaveBeenCalledWith({
      type: "broadcast",
      event: "room.invalidate",
      payload: {},
    });
    await expect(handle.publishInvalidation(9)).resolves.toBe("ok");
    expect(channel.send).toHaveBeenLastCalledWith({
      type: "broadcast",
      event: "room.invalidate",
      payload: { version: 9 },
    });
    handlers.get("broadcast:room.invalidate")?.({
      payload: { version: 9, answer: "must not be sent" },
    });
    expect(onInvalidate).toHaveBeenCalledWith({ version: 9 });
    expect(JSON.stringify(onInvalidate.mock.calls)).not.toContain(
      "must not be sent",
    );
    await expect(handle.trackConnectionStatus("reconnecting")).resolves.toBe(
      "ok",
    );
    expect(channel.track).toHaveBeenCalledWith({
      status: "reconnecting",
      playerId: "player-1",
    });
    handlers.get("presence:leave")?.({});
    expect(onPresenceLeave).toHaveBeenCalledOnce();
  });
});
