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

const pool = "ABCDEFGHIJKLMNOPRSTUVWY".split("");

describe("M3 authoritative round and letter selection RPCs", () => {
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
    await database.exec(migration("0001_m0_contract.sql"));
    await database.exec(migration("0002_m1_foundation.sql"));
    await database.exec(migration("0003_m2_rooms_lobby.sql"));
    await database.exec(migration("0004_m3_round_letter_selection.sql"));
    for (let number = 1; number <= 3; number += 1) {
      await database.exec(
        `insert into auth.users (id) values ('${actorId(number)}')`,
      );
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("starts once, exposes one identical candidate to every member, and replays the receipt", async () => {
    await database.exec(setActor(1));
    const created = await database.query<ResultRow>(`
      select public.room_create('Host', 2, '["Buah", "Hewan"]'::jsonb, 'm3-create') as result
    `);
    const createdResult = created.rows[0]?.result as {
      roomId: string;
      snapshot: { room: { version: number; code: string } };
    };

    await database.exec(setActor(2));
    const joined = await database.query<ResultRow>(`
      select public.room_join(
        '${createdResult.snapshot.room.code}', 'Player', 'm3-join'
      ) as result
    `);
    const joinedResult = joined.rows[0]?.result as {
      snapshot: { room: { version: number } };
    };

    await database.exec(setActor(1));
    const started = await database.query<ResultRow>(`
      select public.room_start(
        '${createdResult.roomId}', ${joinedResult.snapshot.room.version}, 'm3-start'
      ) as result
    `);
    const startedResult = started.rows[0]?.result as {
      ok: boolean;
      replayed: boolean;
      snapshot: {
        state: string;
        room: { version: number };
        currentRound: {
          candidateLetter: string;
          selectionCycle: number;
          version: number;
        };
      };
    };
    expect(startedResult).toMatchObject({
      ok: true,
      replayed: false,
      snapshot: {
        state: "letter_selection",
        currentRound: { selectionCycle: 0, version: 0 },
      },
    });
    expect(pool).toContain(startedResult.snapshot.currentRound.candidateLetter);

    await database.exec(setActor(2));
    const playerSync = await database.query<ResultRow>(
      `select public.room_sync('${createdResult.roomId}') as result`,
    );
    await database.exec(setActor(1));
    const hostSync = await database.query<ResultRow>(
      `select public.room_sync('${createdResult.roomId}') as result`,
    );
    const hostSnapshot = (hostSync.rows[0]?.result as { snapshot: unknown })
      .snapshot;
    const playerSnapshot = (playerSync.rows[0]?.result as { snapshot: unknown })
      .snapshot;
    expect(hostSnapshot).toEqual(playerSnapshot);

    const replay = await database.query<ResultRow>(`
      select public.room_start(
        '${createdResult.roomId}', ${joinedResult.snapshot.room.version}, 'm3-start'
      ) as result
    `);
    const replayResult = replay.rows[0]?.result as {
      replayed: boolean;
      snapshot: { currentRound: { candidateLetter: string } };
    };
    expect(replayResult.replayed).toBe(true);
    expect(replayResult.snapshot.currentRound.candidateLetter).toBe(
      startedResult.snapshot.currentRound.candidateLetter,
    );

    const rounds = await database.query<{ count: number }>(
      `select count(*)::integer as count from public.rounds where room_id = '${createdResult.roomId}'`,
    );
    expect(rounds.rows[0]?.count).toBe(1);
  });

  it("enforces host, version, candidate, different reshuffle, and atomic accept", async () => {
    const roomQuery = await database.query<{ id: string; version: number }>(
      `select id, version from public.rooms order by created_at limit 1`,
    );
    const room = roomQuery.rows[0];
    if (room === undefined) throw new Error("Expected M3 room");

    await database.exec(setActor(2));
    const nonHost = await database.query<ResultRow>(`
      select public.letter_reshuffle('${room.id}', ${room.version}, 'A', 'm3-not-host', 1) as result
    `);
    expect(
      (nonHost.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("NOT_HOST");

    await database.exec(setActor(1));
    const current = await database.query<{
      id: string;
      version: number;
      candidate_letter: string;
    }>(`
      select r.id, rm.version, r.candidate_letter
      from public.rounds r join public.rooms rm on rm.id = r.room_id
      where r.room_id = '${room.id}'
    `);
    const selection = current.rows[0];
    if (selection === undefined) throw new Error("Expected selection round");

    const stale = await database.query<ResultRow>(`
      select public.letter_reshuffle('${room.id}', ${selection.version + 1}, '${selection.candidate_letter}', 'm3-stale', 1) as result
    `);
    expect(
      (stale.rows[0]?.result as { error: { code: string } }).error.code,
    ).toBe("STALE_STATE");

    const reshuffled = await database.query<ResultRow>(`
      select public.letter_reshuffle('${room.id}', ${room.version}, '${selection.candidate_letter}', 'm3-reshuffle', 1) as result
    `);
    const reshuffledResult = reshuffled.rows[0]?.result as {
      ok: boolean;
      snapshot: {
        room: { version: number };
        currentRound: { candidateLetter: string; selectionCycle: number };
      };
    };
    expect(reshuffledResult.ok).toBe(true);
    expect(reshuffledResult.snapshot.currentRound.candidateLetter).not.toBe(
      selection.candidate_letter,
    );
    expect(reshuffledResult.snapshot.currentRound.selectionCycle).toBe(1);

    const rejected = await database.query<{ rejected_letters: string[] }>(
      `select rejected_letters from public.rounds where id = '${selection.id}'`,
    );
    expect(rejected.rows[0]?.rejected_letters).toContain(
      selection.candidate_letter,
    );

    const afterReshuffle = reshuffledResult.snapshot.room.version;
    const duplicateReshuffle = await database.query<ResultRow>(`
      select public.letter_reshuffle('${room.id}', ${room.version}, '${selection.candidate_letter}', 'm3-reshuffle', 1) as result
    `);
    expect(
      (duplicateReshuffle.rows[0]?.result as { replayed: boolean }).replayed,
    ).toBe(true);
    const versionAfterDuplicate = await database.query<{ version: number }>(
      `select version from public.rooms where id = '${room.id}'`,
    );
    expect(versionAfterDuplicate.rows[0]?.version).toBe(afterReshuffle);

    const wrongCandidate = await database.query<ResultRow>(`
      select public.letter_accept('${room.id}', ${afterReshuffle}, '${selection.candidate_letter}', 'm3-wrong-candidate', 1) as result
    `);
    expect(
      (wrongCandidate.rows[0]?.result as { error: { code: string } }).error
        .code,
    ).toBe("STALE_STATE");

    const nextCandidate =
      reshuffledResult.snapshot.currentRound.candidateLetter;
    const accepted = await database.query<ResultRow>(`
      select public.letter_accept('${room.id}', ${afterReshuffle}, '${nextCandidate}', 'm3-accept', 1) as result
    `);
    const acceptedResult = accepted.rows[0]?.result as {
      ok: boolean;
      snapshot: { state: string; currentRound: { acceptedLetter: string } };
    };
    expect(acceptedResult).toMatchObject({
      ok: true,
      snapshot: {
        state: "answering",
        currentRound: { acceptedLetter: nextCandidate },
      },
    });
    expect(JSON.stringify(acceptedResult.snapshot)).not.toContain(
      "candidateLetter",
    );

    const counts = await database.query<{
      submissions: number;
      answers: number;
    }>(`
      select
        (select count(*)::integer from public.submissions where round_id = '${selection.id}') as submissions,
        (select count(*)::integer from public.answers where room_id = '${room.id}') as answers
    `);
    expect(counts.rows[0]).toEqual({ submissions: 2, answers: 4 });

    const acceptReplay = await database.query<ResultRow>(`
      select public.letter_accept('${room.id}', ${afterReshuffle}, '${nextCandidate}', 'm3-accept', 1) as result
    `);
    expect(
      (acceptReplay.rows[0]?.result as { replayed: boolean }).replayed,
    ).toBe(true);
    const acceptedLetters = await database.query<{
      accepted_letters: string[];
    }>(`select accepted_letters from public.rooms where id = '${room.id}'`);
    expect(acceptedLetters.rows[0]?.accepted_letters).toEqual([nextCandidate]);
  });

  it("returns a typed empty-pool error without mutating the selection", async () => {
    await database.exec(setActor(1));
    const room = await database.query<{ id: string; version: number }>(
      `select id, version from public.rooms order by created_at limit 1`,
    );
    const roomRow = room.rows[0];
    if (roomRow === undefined) throw new Error("Expected M3 room");

    const round = await database.query<{
      id: string;
      candidate_letter: string;
      rejected_letters: string[];
    }>(`
      select id, candidate_letter, rejected_letters
      from public.rounds where room_id = '${roomRow.id}'
    `);
    const roundRow = round.rows[0];
    if (roundRow === undefined) throw new Error("Expected selection round");

    // Recreate a selection fixture with every alternative temporarily rejected.
    await database.exec(`
      update public.rooms set state = 'letter_selection', current_round_number = 1
      where id = '${roomRow.id}';
      update public.rounds
      set status = 'letter_selection', accepted_letter = null,
          rejected_letters = ARRAY[
            ${pool
              .filter((letter) => letter !== roundRow.candidate_letter)
              .map((letter) => `'${letter}'`)
              .join(",")}
          ]::text[]
      where id = '${roundRow.id}';
    `);
    const before = await database.query<{
      version: number;
      candidate_letter: string;
      rejected_letters: string[];
    }>(
      `select rm.version, r.candidate_letter, r.rejected_letters from public.rooms rm join public.rounds r on r.room_id = rm.id where rm.id = '${roomRow.id}'`,
    );
    const beforeRow = before.rows[0];
    if (beforeRow === undefined) throw new Error("Expected empty-pool fixture");

    const failure = await database.query<ResultRow>(`
      select public.letter_reshuffle('${roomRow.id}', ${beforeRow.version}, '${beforeRow.candidate_letter}', 'm3-empty', 1) as result
    `);
    expect(
      (
        failure.rows[0]?.result as {
          error: { code: string; retryable: boolean };
        }
      ).error,
    ).toEqual({
      code: "NO_ELIGIBLE_LETTER",
      message:
        "No eligible letter is available. Try again after configuration is refreshed.",
      retryable: true,
    });
    const after = await database.query<{
      version: number;
      candidate_letter: string;
      rejected_letters: string[];
    }>(
      `select rm.version, r.candidate_letter, r.rejected_letters from public.rooms rm join public.rounds r on r.room_id = rm.id where rm.id = '${roomRow.id}'`,
    );
    expect(after.rows[0]).toEqual(beforeRow);
  });

  it("keeps M3 writes behind authenticated RPC privileges", async () => {
    const privileges = await database.query<{
      function_name: string;
      can_execute: boolean;
      table_can_select: boolean;
    }>(`
      select p.proname as function_name,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as can_execute,
        has_table_privilege('authenticated', 'public.rounds', 'SELECT') as table_can_select
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('room_start', 'letter_reshuffle', 'letter_accept')
      order by p.proname
    `);
    expect(privileges.rows).toEqual([
      {
        function_name: "letter_accept",
        can_execute: true,
        table_can_select: false,
      },
      {
        function_name: "letter_reshuffle",
        can_execute: true,
        table_can_select: false,
      },
      {
        function_name: "room_start",
        can_execute: true,
        table_can_select: false,
      },
    ]);
  });
});
