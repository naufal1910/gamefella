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

  it("does not retry an uncertain discovery command without a room authority", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(
      requestRoomMutation({
        url: "/api/room/create",
        body: { idempotencyKey: "create-key" },
        fetchImpl,
      }),
    ).rejects.toThrow("offline");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
