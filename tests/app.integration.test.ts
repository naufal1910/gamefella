import { describe, expect, it } from "vitest";

import { GET as health } from "../app/api/health/route";
import {
  getPublicSupabaseEnv,
  hasPublicSupabaseEnv,
} from "../src/lib/supabase/env";

describe("M1 application boot and public configuration", () => {
  it("serves a minimal health response without provider details", async () => {
    const response = health();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      service: "gamefella",
      milestone: "m1",
    });
  });

  it("accepts only the public URL and publishable-key boundary", () => {
    const environment = {
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    };
    expect(getPublicSupabaseEnv(environment)).toEqual({
      url: "https://example.supabase.co",
      publishableKey: "sb_publishable_test",
    });
    expect(hasPublicSupabaseEnv(environment)).toBe(true);
    expect(hasPublicSupabaseEnv({})).toBe(false);
  });
});
