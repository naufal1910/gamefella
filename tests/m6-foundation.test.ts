import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface ResultRow {
  readonly result: unknown;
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

describe("M6 resilience and lifecycle Supabase boundary", () => {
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
      grant usage on schema realtime to authenticated;
      grant select, insert on realtime.messages to authenticated;
      create function auth.uid() returns uuid language sql stable as
        'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      create function realtime.topic() returns text language sql stable as
        'select current_setting(''realtime.topic'', true)';
    `);
    for (const name of [
      "0001_m0_contract.sql",
      "0002_m1_foundation.sql",
      "0003_m2_rooms_lobby.sql",
      "0004_m3_round_letter_selection.sql",
      "0005_m4_answering.sql",
      "0006_m5_reveal_results.sql",
      "0007_m6_resilience.sql",
    ]) {
      await database.exec(migration(name));
    }
    for (let number = 1; number <= 8; number += 1) {
      await database.exec(
        `insert into auth.users (id) values ('${actorId(number)}')`,
      );
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("restores the authenticated membership marker without changing game authority", async () => {
    await database.exec(setActor(1));
    const created = await database.query<ResultRow>(`
      select public.room_create('Host', 1, '["Buah", "Hewan"]'::jsonb, 'm6-create') as result
    `);
    const initial = created.rows[0]?.result as {
      roomId: string;
      snapshot: { room: { code: string; version: number } };
      actorPlayerId: string;
    };
    const roomId = initial.roomId;

    await database.exec(`
      update public.players
      set connection_status = 'reconnecting', grace_until = now() + interval '5 minutes'
      where room_id = '${roomId}' and auth_user_id = '${actorId(1)}';
      ${setActor(1)}
    `);
    await database.query<ResultRow>(`
      select public.room_set_connection_context(
        '${roomId}', 'reconnect-tab', true, 'reconnecting'
      ) as result
    `);
    const before = await database.query<{ version: number }>(
      `select version from public.rooms where id = '${roomId}'`,
    );
    const restored = await database.query<ResultRow>(`
      select public.room_reconnect('${roomId}', 'm6-reconnect') as result
    `);
    const restoredResult = restored.rows[0]?.result as {
      ok: boolean;
      actorPlayerId: string;
      snapshot: {
        state: string;
        room: { version: number };
        players: Array<{ isHost: boolean; connectionStatus: string }>;
      };
    };

    expect(restoredResult).toMatchObject({
      ok: true,
      actorPlayerId: initial.actorPlayerId,
      snapshot: { state: "lobby" },
    });
    expect(restoredResult.snapshot.players[0]).toMatchObject({
      isHost: true,
      connectionStatus: "reconnecting",
    });
    expect(restoredResult.snapshot.room.version).toBe(before.rows[0]?.version);
    expect(JSON.stringify(restoredResult)).not.toContain("auth_user_id");
    expect(JSON.stringify(restoredResult)).not.toContain("total_score");

    const replay = await database.query<ResultRow>(`
      select public.room_reconnect('${roomId}', 'm6-reconnect') as result
    `);
    expect((replay.rows[0]?.result as { replayed: boolean }).replayed).toBe(
      true,
    );
    const membership = await database.query<{ count: number }>(`
      select count(*)::integer as count
      from public.players where room_id = '${roomId}'
    `);
    expect(membership.rows[0]?.count).toBe(1);
  });

  it("rate-limits repeated failed joins and protects the realtime payload boundary", async () => {
    await database.exec(setActor(2));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await database.query<ResultRow>(`
        select public.room_join('ZZZZZZ', 'Player', 'm6-bad-${attempt}') as result
      `);
      expect(
        (result.rows[0]?.result as { error?: { code: string } }).error?.code,
      ).toBe("ROOM_NOT_FOUND");
    }
    const limited = await database.query<ResultRow>(`
      select public.room_join('ZZZZZZ', 'Player', 'm6-bad-10') as result
    `);
    expect(
      (limited.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("RATE_LIMITED");

    await database.exec(`
      select set_config('realtime.topic', 'room:00000000-0000-4000-8000-000000000000', false);
      set role authenticated;
    `);
    await expect(
      database.exec(`
        insert into realtime.messages (topic, extension, payload)
        values (
          'room:00000000-0000-4000-8000-000000000000', 'broadcast',
          '{"version": 1, "answer": "secret"}'::jsonb
        )
      `),
    ).rejects.toThrow();
    await database.exec(`reset role`);
  });

  it("serializes shared identity connection contexts", async () => {
    await database.exec(setActor(5));
    const created = await database.query<ResultRow>(`
      select public.room_create('Contexts', 1, '["Buah", "Hewan"]'::jsonb, 'contexts-create') as result
    `);
    const roomId = (created.rows[0]?.result as { roomId: string }).roomId;
    await database.query<ResultRow>(`
      select public.room_set_connection_context('${roomId}', 'tab-a', true, 'online') as result
    `);
    await database.query<ResultRow>(`
      select public.room_set_connection_context('${roomId}', 'tab-b', true, 'reconnecting') as result
    `);
    const aggregatedOnline = await database.query<{ status: string }>(`
      select connection_status as status from public.players
      where room_id = '${roomId}' and auth_user_id = '${actorId(5)}'
    `);
    expect(aggregatedOnline.rows[0]?.status).toBe("online");
    const firstClose = await database.query<ResultRow>(`
      select public.room_set_connection_context('${roomId}', 'tab-a', false, 'offline') as result
    `);
    expect(firstClose.rows[0]?.result).toMatchObject({ activeContexts: 1 });
    const stillOnline = await database.query<{ status: string }>(`
      select connection_status as status from public.players
      where room_id = '${roomId}' and auth_user_id = '${actorId(5)}'
    `);
    expect(stillOnline.rows[0]?.status).toBe("reconnecting");
    const finalClose = await database.query<ResultRow>(`
      select public.room_set_connection_context('${roomId}', 'tab-b', false, 'offline') as result
    `);
    expect(finalClose.rows[0]?.result).toMatchObject({ activeContexts: 0 });
    const offline = await database.query<{ status: string }>(`
      select connection_status as status from public.players
      where room_id = '${roomId}' and auth_user_id = '${actorId(5)}'
    `);
    expect(offline.rows[0]?.status).toBe("offline");

    await database.query<ResultRow>(`
      select public.room_set_connection_context('${roomId}', 'crashed', true, 'online') as result
    `);
    await database.exec(`
      update public.room_connection_contexts
      set expires_at = now() - interval '1 second'
      where room_id = '${roomId}' and context_id = 'crashed'
    `);
    const cleaned = await database.query<ResultRow>(`
      select public.cleanup_connection_contexts(1) as result
    `);
    expect(cleaned.rows[0]?.result).toEqual({ cleanedPlayers: 1 });
    const afterCrash = await database.query<{ status: string }>(`
      select connection_status as status from public.players
      where room_id = '${roomId}' and auth_user_id = '${actorId(5)}'
    `);
    expect(afterCrash.rows[0]?.status).toBe("offline");
  });

  it("marks expired rooms authoritatively and performs bounded repeatable cleanup", async () => {
    await database.exec(setActor(3));
    const created = await database.query<ResultRow>(`
      select public.room_create('Expiry', 1, '["Buah", "Hewan"]'::jsonb, 'm6-expiry') as result
    `);
    const room = created.rows[0]?.result as {
      roomId: string;
      snapshot: { room: { code: string } };
    };
    const recovered = await database.query<ResultRow>(`
      select public.room_recover_command('m6-expiry', 'room.create') as result
    `);
    expect(recovered.rows[0]?.result).toEqual(created.rows[0]?.result);

    await database.exec(`
      update public.rooms
      set expires_at = now() - interval '1 second'
      where id = '${room.roomId}';
    `);
    const marked = await database.query<ResultRow>(
      `select public.cleanup_expired_rooms(1) as result`,
    );
    expect(marked.rows[0]?.result).toMatchObject({
      markedExpiredRoomIds: [room.roomId],
      deletedRoomIds: [],
    });
    await database.exec(setActor(4));
    const join = await database.query<ResultRow>(`
      select public.room_join('${room.snapshot.room.code}', 'Late', 'm6-late') as result
    `);
    expect(
      (join.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("ROOM_EXPIRED");
    await database.exec(setActor(3));
    const status = await database.query<ResultRow>(`
      select public.room_set_connection_status('${room.roomId}', 'offline') as result
    `);
    expect(
      (status.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("ROOM_EXPIRED");
    await database.exec(
      `update public.rooms set expired_at = now() - interval '2 hours' where id = '${room.roomId}'`,
    );
    const deleted = await database.query<ResultRow>(
      `select public.cleanup_expired_rooms(1) as result`,
    );
    expect(deleted.rows[0]?.result).toMatchObject({
      markedExpiredRoomIds: [],
      deletedRoomIds: [room.roomId],
    });
    const repeated = await database.query<ResultRow>(
      `select public.cleanup_expired_rooms(1) as result`,
    );
    expect(repeated.rows[0]?.result).toEqual({
      markedExpiredRoomIds: [],
      deletedRoomIds: [],
    });
  });
});
