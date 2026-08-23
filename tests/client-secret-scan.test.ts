import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const scanner = fileURLToPath(
  new URL("../scripts/check-client-secrets.mjs", import.meta.url),
);
const fixtures: string[] = [];

const createTrackedFixture = (contents: string): string => {
  const directory = mkdtempSync(join(process.cwd(), ".gamefella-secret-scan-"));
  fixtures.push(directory);
  writeFileSync(join(directory, "client-config.js"), contents);
  execFileSync("git", ["init", "--quiet"], { cwd: directory });
  execFileSync("git", ["add", "client-config.js"], { cwd: directory });
  return directory;
};

afterEach(() => {
  for (const directory of fixtures.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("client-secret scanner", () => {
  it("rejects tracked Supabase secret keys without printing their values", () => {
    const secretValue = ["sb", "_secret_", "A1".repeat(20)].join("");
    const directory = createTrackedFixture(
      `SUPABASE_SERVICE_ROLE_KEY=${secretValue}\n`,
    );

    const result = spawnSync(process.execPath, [scanner], {
      cwd: directory,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("client-config.js");
    expect(result.stderr).not.toContain(secretValue);
  });

  it("allows only the documented public Supabase browser boundary", () => {
    const publishableValue = ["sb", "_publishable_", "A1".repeat(20)].join("");
    const directory = createTrackedFixture(
      [
        "NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co",
        `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${publishableValue}`,
      ].join("\n"),
    );

    const result = spawnSync(process.execPath, [scanner], {
      cwd: directory,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Client-secret scan passed");
  });

  it("does not exempt a secret beside a public assignment", () => {
    const tokenValue = ["Abcdef", "1234567890".repeat(3)].join("");
    const directory = createTrackedFixture(
      `NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co; AUTH_TOKEN=${tokenValue}\n`,
    );

    const result = spawnSync(process.execPath, [scanner], {
      cwd: directory,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("client-config.js");
    expect(result.stderr).not.toContain(tokenValue);
  });

  it("does not mistake a bundled auth-token expression for a credential", () => {
    const directory = createTrackedFixture(
      "const options={authToken:(0,provider.resolveToken)(client)};\n",
    );

    const result = spawnSync(process.execPath, [scanner], {
      cwd: directory,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Client-secret scan passed");
  });
});
