import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface ResultRow {
  readonly result: unknown;
}

interface CountRow {
  readonly count: number;
}

interface PrivilegeRow {
  readonly function_name: string;
  readonly can_execute: boolean;
}

const migration = (name: string): string =>
  readFileSync(
    new URL(`../supabase/migrations/${name}`, import.meta.url),
    "utf8",
  );

const actorId = (number: number): string =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const setActor = (number: number): string =>
  `select set_config('request.jwt.claim.sub', '${actorId(number)}', false);`;

describe("M2 room/lobby Supabase command boundary", () => {
  const database = new PGlite();

  beforeAll(async () => {
    await database.exec(`
      create schema auth;
      create schema realtime;
      create table auth.users (id uuid primary key);
      create table realtime.messages (
        topic text not null,
        extension text not null,
        payload jsonb not null
      );
      alter table realtime.messages enable row level security;
      create role anon;
      create role authenticated;
      create role service_role;
      grant select, insert on realtime.messages to authenticated;
      create function auth.uid() returns uuid language sql stable as
        'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      create function realtime.topic() returns text language sql stable as
        'select current_setting(''realtime.topic'', true)';
    `);
    await database.exec(migration("0001_m0_contract.sql"));
    await database.exec(migration("0002_m1_foundation.sql"));
    await database.exec(migration("0003_m2_rooms_lobby.sql"));
    for (let number = 1; number <= 10; number += 1) {
      await database.exec(
        `insert into auth.users (id) values ('${actorId(number)}')`,
      );
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("atomically creates a defaulted lobby, membership, categories, and host relation", async () => {
    await database.exec(setActor(1));
    const query = await database.query<ResultRow>(`
      select public.room_create(
        p_display_name => ' Host ',
        p_idempotency_key => 'create-1'
      ) as result
    `);
    const result = query.rows[0]?.result as {
      ok: boolean;
      roomId: string;
      snapshot: {
        room: { code: string; state: string; totalRounds: number };
        playerCount: number;
        maxPlayers: number;
        players: Array<{ id: string; displayName: string; isHost: boolean }>;
        categories: Array<{ name: string; sortOrder: number }>;
      };
    };

    expect(result.ok).toBe(true);
    expect(result.snapshot.room).toMatchObject({
      state: "lobby",
      totalRounds: 3,
    });
    expect(result.snapshot.room.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/u);
    expect(result.snapshot).toMatchObject({ playerCount: 1, maxPlayers: 8 });
    expect(result.snapshot.players).toHaveLength(1);
    expect(result.snapshot.players[0]).toMatchObject({
      displayName: "Host",
      isHost: true,
    });
    expect(result.snapshot.categories.map((category) => category.name)).toEqual(
      ["Buah", "Hewan", "Negara"],
    );
    expect(
      result.snapshot.categories.map((category) => category.sortOrder),
    ).toEqual([0, 1, 2]);

    const rows = await database.query<CountRow>(`
      select (select count(*) from public.rooms) as count
      union all select (select count(*) from public.players)
      union all select (select count(*) from public.categories)
    `);
    expect(rows.rows.map((row) => row.count)).toEqual([1, 1, 3]);

    const replay = await database.query<ResultRow>(`
      select public.room_create(
        p_display_name => ' Host ',
        p_idempotency_key => 'create-1'
      ) as result
    `);
    expect((replay.rows[0]?.result as { replayed: boolean }).replayed).toBe(
      true,
    );
    const changedKey = await database.query<ResultRow>(`
      select public.room_create(
        p_display_name => 'Changed',
        p_idempotency_key => 'create-1'
      ) as result
    `);
    expect(
      (changedKey.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("joins case-insensitively, serializes capacity, and keeps invalid joins atomic", async () => {
    const roomQuery = await database.query<ResultRow>(`
      select code, id from public.rooms limit 1
    `);
    const room = roomQuery.rows[0] as unknown as { code: string; id: string };

    for (let number = 2; number <= 8; number += 1) {
      await database.exec(setActor(number));
      const joined = await database.query<ResultRow>(`
        select public.room_join(
          '${room.code.toLowerCase()}', ' Player ${number} ', 'join-${number}'
        ) as result
      `);
      const result = joined.rows[0]?.result as {
        ok: boolean;
        snapshot?: { playerCount: number };
        error?: { code: string };
      };
      expect(result.ok).toBe(true);
      expect(result.snapshot?.playerCount).toBe(number);
    }

    await database.exec(setActor(9));
    const full = await database.query<ResultRow>(`
      select public.room_join('${room.code}', 'Ninth', 'join-9') as result
    `);
    expect(
      (full.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("ROOM_FULL");

    const membershipCount = await database.query<CountRow>(`
      select count(*) as count from public.players where room_id = '${room.id}'
    `);
    expect(membershipCount.rows[0]?.count).toBe(8);

    await database.exec(setActor(10));
    const duplicate = await database.query<ResultRow>(`
      select public.room_join('${room.code}', ' player 2 ', 'join-duplicate') as result
    `);
    expect(
      (duplicate.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("ROOM_FULL");
    const afterDuplicate = await database.query<CountRow>(`
      select count(*) as count from public.players where room_id = '${room.id}'
    `);
    expect(afterDuplicate.rows[0]?.count).toBe(8);
  });

  it("returns safe lobby sync data and enforces host/min-player start guards without a transition", async () => {
    const roomQuery = await database.query<{ id: string }>(
      `select id from public.rooms limit 1`,
    );
    const roomId = roomQuery.rows[0]?.id;

    await database.exec(setActor(1));
    const sync = await database.query<ResultRow>(
      `select public.room_sync('${roomId}') as result`,
    );
    const syncResult = sync.rows[0]?.result as {
      kind: string;
      snapshot: {
        state: string;
        playerCount: number;
        maxPlayers: number;
        players: Array<Record<string, unknown>>;
      };
    };
    expect(syncResult.kind).toBe("snapshot");
    expect(syncResult.snapshot).toMatchObject({
      state: "lobby",
      playerCount: 8,
      maxPlayers: 8,
    });
    expect(syncResult.snapshot.players[0]).not.toHaveProperty("authUserId");
    expect(syncResult.snapshot.players[0]).not.toHaveProperty("normalizedName");

    const start = await database.query<ResultRow>(`
      select public.room_start('${roomId}', 7, 'start-1') as result
    `);
    expect(
      (start.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("NOT_IMPLEMENTED");
    const state = await database.query<{ state: string; version: number }>(
      `select state, version from public.rooms where id = '${roomId}'`,
    );
    expect(state.rows[0]).toMatchObject({ state: "lobby", version: 7 });

    await database.exec(setActor(8));
    const nonHost = await database.query<ResultRow>(`
      select public.room_start('${roomId}', 7, 'start-player') as result
    `);
    expect(
      (nonHost.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("NOT_HOST");

    const functions = await database.query<PrivilegeRow>(`
      select p.proname as function_name,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as can_execute
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('room_create', 'room_join', 'room_start')
      order by p.proname
    `);
    expect(functions.rows).toEqual([
      { function_name: "room_create", can_execute: true },
      { function_name: "room_join", can_execute: true },
      { function_name: "room_start", can_execute: true },
    ]);
  });

  it("persists only the authenticated member connection status", async () => {
    const roomQuery = await database.query<{ id: string }>(
      `select id from public.rooms limit 1`,
    );
    const roomId = roomQuery.rows[0]?.id;
    await database.exec(`
      update public.players set connection_status = 'online', grace_until = null
      where room_id = '${roomId}'
    `);
    await database.exec(setActor(2));
    const updated = await database.query<{ updated: boolean }>(`
      select public.room_set_connection_status(
        '${roomId}', 'reconnecting'
      ) as updated
    `);
    expect(updated.rows[0]?.updated).toBe(true);
    const players = await database.query<{
      auth_user_id: string;
      connection_status: string;
      grace_until: string | null;
    }>(`
      select auth_user_id, connection_status, grace_until
      from public.players where room_id = '${roomId}' order by joined_order
    `);
    expect(players.rows[1]).toMatchObject({
      auth_user_id: actorId(2),
      connection_status: "reconnecting",
    });
    expect(players.rows[1]?.grace_until).not.toBeNull();
    expect(
      players.filter((player) => player.connection_status === "online"),
    ).toHaveLength(7);

    await database.exec(setActor(10));
    const denied = await database.query<{ updated: boolean }>(`
      select public.room_set_connection_status('${roomId}', 'offline') as updated
    `);
    expect(denied.rows[0]?.updated).toBe(false);
  });

  it("does not infer disconnects from elapsed heartbeat time", async () => {
    const roomQuery = await database.query<{ id: string }>(
      `select id from public.rooms limit 1`,
    );
    const roomId = roomQuery.rows[0]?.id;
    await database.exec(setActor(1));
    await database.exec(`
      update public.players set connection_status = 'online',
        last_seen_at = now() - interval '31 seconds'
      where room_id = '${roomId}' and auth_user_id = '${actorId(3)}'
    `);
    await database.query<ResultRow>(
      `select public.room_sync('${roomId}') as result`,
    );
    const connected = await database.query<{
      connection_status: string;
      grace_until: string | null;
    }>(`
      select connection_status, grace_until from public.players
      where room_id = '${roomId}' and auth_user_id = '${actorId(3)}'
    `);
    expect(connected.rows[0]).toMatchObject({
      connection_status: "online",
      grace_until: null,
    });
  });

  it("reconciles only players absent from trusted presence state", async () => {
    const room = await database.query<{ id: string }>(
      `select id from public.rooms limit 1`,
    );
    const roomId = room.rows[0]?.id;
    const active = await database.query<{ id: string }>(`
      select id from public.players where room_id = '${roomId}'
        and auth_user_id = '${actorId(1)}'
    `);
    await database.query<ResultRow>(`
      select public.room_reconcile_presence(
        '${roomId}', array['${active.rows[0]?.id}']::uuid[]
      ) as result
    `);
    const statuses = await database.query<{ connection_status: string }>(`
      select connection_status from public.players
      where room_id = '${roomId}' order by joined_order
    `);
    expect(statuses.rows[0]?.connection_status).toBe("online");
    expect(
      statuses.rows
        .slice(1)
        .every((player) => player.connection_status === "reconnecting"),
    ).toBe(true);
  });

  it("binds presence identity to the authenticated room membership", async () => {
    const room = await database.query<{ id: string }>(
      `select id from public.rooms limit 1`,
    );
    const roomId = room.rows[0]?.id;
    const players = await database.query<{ id: string; auth_user_id: string }>(`
      select id, auth_user_id from public.players
      where room_id = '${roomId}' order by joined_order limit 2
    `);
    await database.exec(setActor(1));
    await database.exec(
      `select set_config('realtime.topic', 'room:${roomId}', false)`,
    );
    await database.exec(`set role authenticated`);
    await expect(
      database.exec(`
        insert into realtime.messages (topic, extension, payload)
        values ('room:${roomId}', 'presence',
          '{"playerId":"${players.rows[1]?.id}"}'::jsonb)
      `),
    ).rejects.toThrow();
    await database.exec(`
      insert into realtime.messages (topic, extension, payload)
      values ('room:${roomId}', 'presence',
        '{"playerId":"${players.rows[0]?.id}"}'::jsonb)
    `);
    await database.exec(`reset role`);
  });
});
