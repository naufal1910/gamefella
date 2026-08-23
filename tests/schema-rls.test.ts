import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  MVP_RLS_BOUNDARIES,
  MVP_SCHEMA_CONTRACT,
} from "../src/domain/schema-contract.js";

describe("migration and RLS acceptance fixtures", () => {
  const sql = readFileSync(
    new URL("../supabase/migrations/0001_m0_contract.sql", import.meta.url),
    "utf8",
  );

  it("enumerates all six MVP entities and their uniqueness boundaries", () => {
    expect(Object.keys(MVP_SCHEMA_CONTRACT).sort()).toEqual([
      "Answer",
      "Category",
      "Player",
      "Room",
      "Round",
      "Submission",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Room.uniqueKeys).toContainEqual(["code"]);
    expect(MVP_SCHEMA_CONTRACT.Player.uniqueKeys).toContainEqual([
      "room_id",
      "normalized_name",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Player.uniqueKeys).toContainEqual([
      "room_id",
      "auth_user_id",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Category.uniqueKeys).toContainEqual([
      "room_id",
      "normalized_name",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Round.uniqueKeys).toContainEqual([
      "room_id",
      "round_number",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Submission.uniqueKeys).toContainEqual([
      "round_id",
      "player_id",
    ]);
    expect(MVP_SCHEMA_CONTRACT.Answer.uniqueKeys).toContainEqual([
      "submission_id",
      "category_id",
    ]);
  });

  it("contains migration tables, RLS enablement, and owner/privacy policies", () => {
    for (const table of [
      "rooms",
      "players",
      "categories",
      "rounds",
      "submissions",
      "answers",
    ]) {
      expect(sql).toContain(`create table public.${table}`);
      expect(sql).toContain(
        `alter table public.${table} enable row level security`,
      );
    }
    expect(sql).toContain("unique (room_id, normalized_name)");
    expect(sql).toContain("unique (room_id, auth_user_id)");
    expect(sql).toContain("unique (room_id, round_number)");
    expect(sql).toContain("unique (round_id, player_id)");
    expect(sql).toContain("unique (submission_id, category_id)");
    expect(sql).toContain("create policy submissions_owner_read");
    expect(sql).toContain("create policy answers_owner_read");
    expect(sql).not.toContain("create policy rounds_member_read");
    expect(sql).toContain("No INSERT/UPDATE/DELETE policies");
    expect(sql).toContain("currentRevealIndex");
  });

  it("records the privacy boundary separately from provider implementation", () => {
    expect(MVP_RLS_BOUNDARIES.answer).toContain("current-category");
    expect(MVP_SCHEMA_CONTRACT.Answer.privacy).toBe("owner_raw_read");
    expect(MVP_SCHEMA_CONTRACT.Submission.privacy).toBe("owner_raw_read");
    expect(MVP_SCHEMA_CONTRACT.Room.notes).toContain("cannot directly mutate");
  });
});
