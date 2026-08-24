import { describe, expect, it, vi } from "vitest";

import { requestRoomMutation } from "../src/features/room/request";

const response = (value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("uncertain room command transport", () => {
  it("checks the authoritative snapshot before retrying the same command key", async () => {
    const order: string[] = [];
    let attempts = 0;
    const fetchImpl = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        order.push("first");
        throw new Error("connection reset");
      }
      order.push("retry");
      return response({ ok: true, kind: "snapshot" });
    });
    const resync = vi.fn(async () => {
      order.push("sync");
      return {
        ok: true as const,
        kind: "not_found" as const,
        snapshot: null,
      };
    });

    const result = await requestRoomMutation({
      url: "/api/room/submit",
      body: { idempotencyKey: "same-key" },
      roomId: "room-1",
      resync,
      fetchImpl,
    });

    expect(result).toEqual({
      data: { ok: true, kind: "snapshot" },
      retriedAfterUncertainty: true,
    });
    expect(order).toEqual(["first", "sync", "retry"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(resync).toHaveBeenCalledOnce();
  });

  it("checks a discovery receipt before retrying with the same body", async () => {
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (_input, init) => {
      bodies.push(String(init?.body));
      if (bodies.length === 1) throw new Error("offline");
      return response({ ok: true });
    });
    const recover = vi.fn(async () => null);

    await requestRoomMutation({
      url: "/api/room/create",
      body: { idempotencyKey: "create-key" },
      recover,
      fetchImpl,
    });
    expect(recover).toHaveBeenCalledOnce();
    expect(bodies).toEqual([
      '{"idempotencyKey":"create-key"}',
      '{"idempotencyKey":"create-key"}',
    ]);
  });

  it("returns a recovered discovery receipt without retrying", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });
    const recovered = { ok: true, roomId: "room-1" };
    const result = await requestRoomMutation({
      url: "/api/room/join",
      body: { idempotencyKey: "join-key" },
      recover: async () => recovered,
      fetchImpl,
    });
    expect(result.data).toBe(recovered);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
