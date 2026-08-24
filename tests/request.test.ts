import { describe, expect, it, vi } from "vitest";

import { requestRoomMutation } from "../src/features/room/request";

const response = (value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const serviceUnavailable = (value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status: 503,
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

  it("treats a service response as uncertain before retrying", async () => {
    const order: string[] = [];
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(async () => {
        order.push("service");
        return serviceUnavailable({ ok: false });
      })
      .mockImplementationOnce(async () => {
        order.push("retry");
        return response({ ok: true });
      });
    const result = await requestRoomMutation({
      url: "/api/room/create",
      body: { idempotencyKey: "same-key" },
      recover: async () => {
        order.push("recover");
        return null;
      },
      fetchImpl,
    });
    expect(result.retriedAfterUncertainty).toBe(true);
    expect(order).toEqual(["service", "recover", "retry"]);
  });

  it("bounds a stalled authoritative recovery check", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(response({ ok: true }));
    const recover = vi.fn(
      (signal: AbortSignal) =>
        new Promise<null>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const pending = requestRoomMutation({
      url: "/api/room/join",
      body: { idempotencyKey: "same-key" },
      recover,
      timeoutMs: 10,
      fetchImpl,
    });
    await vi.advanceTimersByTimeAsync(10);
    await expect(pending).resolves.toMatchObject({
      retriedAfterUncertainty: true,
    });
    vi.useRealTimers();
  });
});
