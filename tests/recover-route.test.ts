import { describe, expect, it } from "vitest";

import { POST } from "../app/api/room/recover/route";

describe("room recovery HTTP input boundary", () => {
  it.each([
    ["malformed JSON", "{"],
    ["null JSON", "null"],
    ["array JSON", "[]"],
  ])("returns INVALID_COMMAND for %s", async (_label, body) => {
    const response = await POST(
      new Request("http://localhost/api/room/recover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND" },
    });
  });
});
