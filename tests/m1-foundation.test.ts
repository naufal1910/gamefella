import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface TableSecurityRow {
  readonly table_name: string;
  readonly row_security: boolean;
}

interface NameRow {
  readonly name: string;
}

interface ConstraintRow {
  readonly constraint_name: string;
}

interface PrivilegeRow {
  readonly table_name: string;
  readonly can_select: boolean;
  readonly can_insert: boolean;
  readonly can_update: boolean;
  readonly can_delete: boolean;
}

interface FunctionPrivilegeRow {
  readonly can_execute: boolean;
}

interface SyncRow {
  readonly result: unknown;
}

const readMigration = (name: string): string =>
  readFileSync(
    new URL(`../supabase/migrations/${name}`, import.meta.url),
    "utf8",
  );

describe("M1 Supabase foundation", () => {
  const database = new PGlite();

  beforeAll(async () => {
    await database.exec(`
      create schema auth;
      create table auth.users (id uuid primary key);
      create role anon;
      create role authenticated;
      create function auth.uid() returns uuid language sql stable as
        'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    `);
    await database.exec(readMigration("0001_m0_contract.sql"));
    await database.exec(readMigration("0002_m1_foundation.sql"));
  });

  afterAll(async () => {
    await database.close();
  });

  it("applies the ordered foundation with timestamps, indexes, relationships, and RLS", async () => {
    const tables = await database.query<TableSecurityRow>(`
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

    const timestampColumns = await database.query<NameRow>(`
      select table_name || '.' || column_name as name
      from information_schema.columns
      where table_schema = 'public'
        and column_name in ('created_at', 'updated_at')
      order by name
    `);
    expect(timestampColumns.rows.map(({ name }) => name)).toEqual([
      "answers.created_at",
      "answers.updated_at",
      "categories.created_at",
      "categories.updated_at",
      "players.created_at",
      "players.updated_at",
      "rooms.created_at",
      "rooms.updated_at",
      "rounds.created_at",
      "rounds.updated_at",
      "submissions.created_at",
      "submissions.updated_at",
    ]);

    const indexes = await database.query<NameRow>(`
      select indexname as name
      from pg_indexes
      where schemaname = 'public'
    `);
    for (const name of [
      "rooms_state_expiry_idx",
      "rooms_activity_idx",
      "players_room_join_order_idx",
      "players_room_connection_idx",
      "categories_room_order_idx",
      "rounds_room_status_idx",
      "submissions_room_round_status_idx",
      "answers_category_idx",
    ]) {
      expect(indexes.rows).toContainEqual({ name });
    }

    const relationships = await database.query<ConstraintRow>(`
      select constraint_name
      from information_schema.table_constraints
      where constraint_schema = 'public'
        and constraint_name in (
          'rooms_host_player_room_fk',
          'submissions_round_room_fk',
          'submissions_player_room_fk',
          'answers_submission_room_fk',
          'answers_category_room_fk'
        )
    `);
    expect(
      relationships.rows.map(({ constraint_name }) => constraint_name).sort(),
    ).toEqual([
      "answers_category_room_fk",
      "answers_submission_room_fk",
      "rooms_host_player_room_fk",
      "submissions_player_room_fk",
      "submissions_round_room_fk",
    ]);

    const privileges = await database.query<PrivilegeRow>(`
      select table_name,
        has_table_privilege('authenticated', 'public.' || table_name, 'SELECT') as can_select,
        has_table_privilege('authenticated', 'public.' || table_name, 'INSERT') as can_insert,
        has_table_privilege('authenticated', 'public.' || table_name, 'UPDATE') as can_update,
        has_table_privilege('authenticated', 'public.' || table_name, 'DELETE') as can_delete
      from (values
        ('rooms'), ('players'), ('categories'), ('rounds'), ('submissions'), ('answers')
      ) as foundation(table_name)
      order by table_name
    `);
    expect(privileges.rows).toEqual(
      [
        "answers",
        "categories",
        "players",
        "rooms",
        "rounds",
        "submissions",
      ].map((table_name) => ({
        table_name,
        can_select: false,
        can_insert: false,
        can_update: false,
        can_delete: false,
      })),
    );

    const functionPrivileges = await database.query<FunctionPrivilegeRow>(`
      select has_function_privilege('authenticated', 'public.room_sync(uuid)', 'EXECUTE') as can_execute
    `);
    expect(functionPrivileges.rows[0]?.can_execute).toBe(true);
  });

  it("returns a member-only lobby projection and a non-member not-found response", async () => {
    const actorId = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";
    const roomId = "33333333-3333-4333-8333-333333333333";
    const playerId = "44444444-4444-4444-8444-444444444444";
    const categoryId = "55555555-5555-4555-8555-555555555555";

    await database.exec(`
      insert into auth.users (id) values ('${actorId}');
      insert into public.rooms (
        id, code, game_type, total_rounds, pool_version, expires_at
      ) values (
        '${roomId}', 'ABCDEF', 'abc_five_basics', 1, 'abc-5-dasar-v1', now() + interval '1 hour'
      );
      insert into public.players (
        id, room_id, auth_user_id, display_name, normalized_name, joined_order
      ) values (
        '${playerId}', '${roomId}', '${actorId}', 'Host', 'host', 0
      );
      update public.rooms set host_player_id = '${playerId}' where id = '${roomId}';
      insert into public.categories (id, room_id, name, normalized_name, sort_order)
      values ('${categoryId}', '${roomId}', 'Buah', 'buah', 0);
      select set_config('request.jwt.claim.sub', '${actorId}', false);
    `);

    const member = await database.query<SyncRow>(
      `select public.room_sync('${roomId}') as result`,
    );
    const memberResult = member.rows[0]?.result as {
      kind: string;
      snapshot?: {
        state: string;
        players: Array<Record<string, unknown>>;
      };
    };
    expect(memberResult.kind).toBe("snapshot");
    expect(memberResult.snapshot?.state).toBe("lobby");
    expect(memberResult.snapshot?.players[0]).not.toHaveProperty("authUserId");
    expect(memberResult.snapshot?.players[0]).not.toHaveProperty("totalScore");

    await database.exec(
      `select set_config('request.jwt.claim.sub', '${otherId}', false)`,
    );
    const nonMember = await database.query<SyncRow>(
      `select public.room_sync('${roomId}') as result`,
    );
    expect(nonMember.rows[0]?.result).toEqual({ kind: "not_found" });
  });

  it("rejects host and answer relationships across rooms", async () => {
    const roomA = "10101010-1010-4010-8010-101010101010";
    const roomB = "20202020-2020-4020-8020-202020202020";
    const playerA = "30303030-3030-4030-8030-303030303030";
    const playerB = "40404040-4040-4040-8040-404040404040";
    const roundA = "50505050-5050-4050-8050-505050505050";
    const submissionA = "60606060-6060-4060-8060-606060606060";
    const categoryB = "70707070-7070-4070-8070-707070707070";

    await database.exec(`
      insert into auth.users (id) values
        ('10101010-aaaa-4010-8010-101010101010'),
        ('20202020-bbbb-4020-8020-202020202020');
      insert into public.rooms (
        id, code, game_type, total_rounds, pool_version, expires_at
      ) values
        ('${roomA}', 'CDEFGH', 'abc_five_basics', 1, 'abc-5-dasar-v1', now() + interval '1 hour'),
        ('${roomB}', 'DEFGHJ', 'abc_five_basics', 1, 'abc-5-dasar-v1', now() + interval '1 hour');
      insert into public.players (
        id, room_id, auth_user_id, display_name, normalized_name, joined_order
      ) values
        ('${playerA}', '${roomA}', '10101010-aaaa-4010-8010-101010101010', 'A', 'a', 0),
        ('${playerB}', '${roomB}', '20202020-bbbb-4020-8020-202020202020', 'B', 'b', 0);
      insert into public.rounds (
        id, room_id, round_number, status, candidate_letter
      ) values ('${roundA}', '${roomA}', 1, 'letter_selection', 'A');
      insert into public.submissions (id, room_id, round_id, player_id)
      values ('${submissionA}', '${roomA}', '${roundA}', '${playerA}');
      insert into public.categories (id, room_id, name, normalized_name, sort_order)
      values ('${categoryB}', '${roomB}', 'Benda', 'benda', 0);
    `);

    await expect(
      database.exec(
        `update public.rooms set host_player_id = '${playerB}' where id = '${roomA}'`,
      ),
    ).rejects.toThrow();
    await expect(
      database.exec(`
        insert into public.answers (
          id, room_id, submission_id, category_id, raw_value, normalized_value
        ) values (
          '80808080-8080-4080-8080-808080808080', '${roomA}',
          '${submissionA}', '${categoryB}', 'Apel', 'apel'
        )
      `),
    ).rejects.toThrow();
  });

  it("resolves reveal categories by their ordered position", async () => {
    const actorId = "66666666-6666-4666-8666-666666666666";
    const roomId = "77777777-7777-4777-8777-777777777777";
    const playerId = "88888888-8888-4888-8888-888888888888";
    const roundId = "99999999-9999-4999-8999-999999999999";
    const categoryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    await database.exec(`
      insert into auth.users (id) values ('${actorId}');
      insert into public.rooms (
        id, code, game_type, state, total_rounds, current_round_number,
        pool_version, expires_at
      ) values (
        '${roomId}', 'BCDEFG', 'abc_five_basics', 'lobby', 1, 1,
        'abc-5-dasar-v1', now() + interval '1 hour'
      );
      insert into public.players (
        id, room_id, auth_user_id, display_name, normalized_name, joined_order
      ) values (
        '${playerId}', '${roomId}', '${actorId}', 'Host', 'host', 0
      );
      update public.rooms
      set host_player_id = '${playerId}', state = 'reveal'
      where id = '${roomId}';
      insert into public.categories (id, room_id, name, normalized_name, sort_order)
      values ('${categoryId}', '${roomId}', 'Buah', 'buah', 10);
      insert into public.rounds (
        id, room_id, round_number, status, candidate_letter, accepted_letter,
        current_reveal_index
      ) values (
        '${roundId}', '${roomId}', 1, 'reveal', 'A', 'A', 0
      );
      select set_config('request.jwt.claim.sub', '${actorId}', false);
    `);

    const member = await database.query<SyncRow>(
      `select public.room_sync('${roomId}') as result`,
    );
    const result = member.rows[0]?.result as {
      kind: string;
      snapshot?: {
        currentRevealIndex: number;
        currentCategory: { id: string; sortOrder: number; index: number };
      };
    };

    expect(result.kind).toBe("snapshot");
    expect(result.snapshot?.currentRevealIndex).toBe(0);
    expect(result.snapshot?.currentCategory).toMatchObject({
      id: categoryId,
      sortOrder: 10,
      index: 0,
    });
  });
});
