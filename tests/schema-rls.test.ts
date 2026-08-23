import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

import {
  MVP_RLS_BOUNDARIES,
  MVP_SCHEMA_CONTRACT,
} from "../src/domain/schema-contract.js";

interface TableRow {
  readonly table_name: string;
  readonly row_security: boolean;
}

interface ConstraintRow {
  readonly table_name: string;
  readonly columns: string[];
}

interface PolicyRow {
  readonly policyname: string;
  readonly tablename: string;
  readonly cmd: string;
  readonly roles: string[];
}

describe("migration and RLS acceptance fixtures", () => {
  const database = new PGlite();

  beforeAll(async () => {
    const migration = readFileSync(
      new URL("../supabase/migrations/0001_m0_contract.sql", import.meta.url),
      "utf8",
    );
    await database.exec(`
      create schema auth;
      create table auth.users (id uuid primary key);
      create role authenticated;
      create function auth.uid() returns uuid language sql stable as
        'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    `);
    await database.exec(migration);
  });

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

  it("applies tables, uniqueness constraints, and row-level security", async () => {
    const tables = await database.query<TableRow>(`
      select c.relname as table_name, c.relrowsecurity as row_security
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by c.relname
    `);
    expect(tables.rows).toEqual(
      [
        "answers",
        "categories",
        "players",
        "rooms",
        "rounds",
        "submissions",
      ].map((table_name) => ({ table_name, row_security: true })),
    );

    const constraints = await database.query<ConstraintRow>(`
      select c.relname as table_name,
             array_agg(a.attname order by keys.ordinality)::text[] as columns
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      cross join lateral unnest(con.conkey) with ordinality as keys(attnum, ordinality)
      join pg_attribute a on a.attrelid = c.oid and a.attnum = keys.attnum
      where con.contype = 'u'
      group by c.relname, con.oid
    `);
    const uniqueKeys = constraints.rows.map(({ table_name, columns }) => ({
      table_name,
      columns,
    }));
    for (const entity of Object.values(MVP_SCHEMA_CONTRACT)) {
      for (const columns of entity.uniqueKeys) {
        expect(uniqueKeys).toContainEqual({
          table_name: entity.table,
          columns,
        });
      }
    }
  });

  it("installs only the intended browser read policies", async () => {
    const policies = await database.query<PolicyRow>(`
      select policyname, tablename, cmd, roles::text[]
      from pg_policies
      where schemaname = 'public'
      order by policyname
    `);
    expect(policies.rows).toEqual([
      {
        policyname: "answers_owner_read",
        tablename: "answers",
        cmd: "SELECT",
        roles: ["authenticated"],
      },
      {
        policyname: "categories_member_read",
        tablename: "categories",
        cmd: "SELECT",
        roles: ["authenticated"],
      },
      {
        policyname: "players_self_read",
        tablename: "players",
        cmd: "SELECT",
        roles: ["authenticated"],
      },
      {
        policyname: "rooms_member_read",
        tablename: "rooms",
        cmd: "SELECT",
        roles: ["authenticated"],
      },
      {
        policyname: "submissions_owner_read",
        tablename: "submissions",
        cmd: "SELECT",
        roles: ["authenticated"],
      },
    ]);
  });

  it("records the privacy boundary separately from provider implementation", () => {
    expect(MVP_RLS_BOUNDARIES.answer).toContain("current-category");
    expect(MVP_SCHEMA_CONTRACT.Answer.privacy).toBe("owner_raw_read");
    expect(MVP_SCHEMA_CONTRACT.Submission.privacy).toBe("owner_raw_read");
    expect(MVP_SCHEMA_CONTRACT.Room.notes).toContain("cannot directly mutate");
  });
});
