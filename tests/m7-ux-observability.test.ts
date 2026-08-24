import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Launcher } from "../app/launcher";
import { clientSafeError } from "../src/domain/errors";
import {
  logOperationalCommand,
  OPERATIONAL_LOG_FIELDS,
} from "../src/lib/observability";
import {
  connectionLabel,
  playerConnectionLabel,
  sessionStatusLabel,
} from "../src/lib/ui-copy";

const ROOM_ID = "00000000-0000-4000-8000-000000000001";
const PLAYER_ID = "00000000-0000-4000-8000-000000000002";

const capturedLogs: string[] = [];
const originalInfo = console.info;

afterEach(() => {
  console.info = originalInfo;
  capturedLogs.splice(0);
});

describe("M7 Bahasa Indonesia UI contract", () => {
  it("provides localized connection, session, and error copy", () => {
    expect(connectionLabel("reconnecting")).toContain("Menghubungkan kembali");
    expect(playerConnectionLabel("offline")).toBe("Tidak terhubung");
    expect(sessionStatusLabel("loading")).toContain("Membuat atau memulihkan");
    expect(clientSafeError("SERVICE_UNAVAILABLE").message).toContain(
      "Layanan permainan",
    );
  });

  it("renders the launcher with semantic localized controls", () => {
    const markup = renderToStaticMarkup(createElement(Launcher));

    expect(markup).toContain("ABC 5 Dasar");
    expect(markup).toContain("Buat ruang");
    expect(markup).toContain("Gabung ke ruang");
    expect(markup).toContain('aria-labelledby="launcher-title"');
    expect(markup).not.toContain("Create a room");
  });

  it("renders hostile user text as escaped plain text", () => {
    const hostile = '<script>alert("x")</script> **bukan format**';
    const markup = renderToStaticMarkup(createElement("span", null, hostile));

    expect(markup).toContain("&lt;script&gt;");
    expect(markup).toContain("**bukan format**");
    expect(markup).not.toContain("<script>");
  });
});

describe("M7 operational logging allowlist", () => {
  it("emits only approved fields and redacts content outside the contract", () => {
    console.info = vi.fn((line: string) => capturedLogs.push(line));
    const answerText = "<script>jawaban rahasia</script>";
    const providerMessage = "postgres password and JWT provider detail";

    logOperationalCommand(
      {
        type: "answer.update_draft",
        roomId: ROOM_ID,
        expectedVersion: 7,
      },
      {
        ok: false,
        roomId: ROOM_ID,
        actorPlayerId: PLAYER_ID,
        error: { code: "SERVICE_UNAVAILABLE", message: providerMessage },
        answerText,
        snapshot: {
          room: { version: 8 },
          state: "answering",
          answerText,
        },
      },
      Date.now() - 4,
    );

    expect(capturedLogs).toHaveLength(1);
    const record = JSON.parse(capturedLogs[0] ?? "null") as Record<
      string,
      unknown
    >;
    expect(Object.keys(record).sort()).toEqual(
      [...OPERATIONAL_LOG_FIELDS].sort(),
    );
    expect(record).toMatchObject({
      command: "answer.update_draft",
      room_id: ROOM_ID,
      player_id: PLAYER_ID,
      room_version_before: null,
      room_version_after: 8,
      state_before: null,
      state_after: "answering",
      error_code: "SERVICE_UNAVAILABLE",
    });
    expect(JSON.stringify(record)).not.toContain(answerText);
    expect(JSON.stringify(record)).not.toContain(providerMessage);
  });

  it("does not invent prior state or version from command input", () => {
    console.info = vi.fn((line: string) => capturedLogs.push(line));

    logOperationalCommand(
      { type: "game.start", roomId: ROOM_ID, expectedVersion: 4 },
      {
        ok: false,
        roomId: ROOM_ID,
        error: { code: "STALE_STATE" },
        snapshot: { room: { version: 5 }, state: "answering" },
      },
      Date.now(),
    );

    const record = JSON.parse(capturedLogs[0] ?? "null") as Record<
      string,
      unknown
    >;
    expect(record).toMatchObject({
      command: "game.start",
      room_version_before: null,
      room_version_after: 5,
      state_before: null,
      state_after: "answering",
      error_code: "STALE_STATE",
    });
  });
});
