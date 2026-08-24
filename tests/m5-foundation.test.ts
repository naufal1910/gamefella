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

const sqlLiteral = (value: string): string =>
  `'${value.replaceAll("'", "''")}'`;

const resultOf = (value: unknown): Record<string, any> =>
  value as Record<string, any>;

describe("M5 authoritative reveal and results", () => {
  const database = new PGlite();
  let keyNumber = 0;

  const key = (prefix: string): string => `${prefix}-${keyNumber++}`;

  const call = async (query: string): Promise<Record<string, any>> => {
    const result = await database.query<ResultRow>(query);
    return resultOf(result.rows[0]?.result);
  };

  const categoriesFor = async (roomId: string): Promise<[string, string]> => {
    const result = await database.query<{ id: string }>(`
      select id from public.categories
      where room_id = ${sqlLiteral(roomId)} order by sort_order
    `);
    const first = result.rows[0]?.id;
    const second = result.rows[1]?.id;
    if (first === undefined || second === undefined) {
      throw new Error("Expected two categories");
    }
    return [first, second];
  };

  const revealRound = async (roomId: string, version: number) => {
    await database.exec(setActor(1));
    const revealed = await call(
      `select public.round_reveal(${sqlLiteral(roomId)}, ${version},
       (select current_round_number from public.rooms where id = ${sqlLiteral(roomId)}),
       ${sqlLiteral(key("reveal"))}) as result`,
    );
    expect(revealed.ok).toBe(true);
    return revealed;
  };

  const finishReveal = async (
    roomId: string,
    roundNumber: number,
    revealed: Record<string, any>,
  ) => {
    let latest = revealed;
    for (const index of [0, 1]) {
      await database.exec(setActor(1));
      latest = await call(
        `select public.reveal_next_category(${sqlLiteral(roomId)},
         ${latest.snapshot.room.version}, ${roundNumber}, ${index},
         ${sqlLiteral(key("advance"))}) as result`,
      );
      expect(latest.ok).toBe(true);
    }
    expect(latest.snapshot.state).toBe("round_result");
    return latest;
  };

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
    ]) {
      await database.exec(migration(name));
    }
    for (let number = 1; number <= 4; number += 1) {
      await database.exec(
        `insert into auth.users (id) values ('${actorId(number)}')`,
      );
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("runs three rounds with frozen scoring, private reveal scope, and final results", async () => {
    await database.exec(setActor(1));
    let created = await call(
      `select public.room_create('Host', 3, '["Buah", "Hewan"]'::jsonb,
       ${sqlLiteral(key("create"))}) as result`,
    );
    const roomId = created.roomId as string;
    const code = created.snapshot.room.code as string;

    await database.exec(setActor(2));
    let joined = await call(
      `select public.room_join(${sqlLiteral(code)}, 'Player Two',
       ${sqlLiteral(key("join"))}) as result`,
    );
    await database.exec(setActor(3));
    joined = await call(
      `select public.room_join(${sqlLiteral(code)}, 'Player Three',
       ${sqlLiteral(key("join"))}) as result`,
    );

    await database.exec(setActor(1));
    let started = await call(
      `select public.room_start(${sqlLiteral(roomId)},
       ${joined.snapshot.room.version}, ${sqlLiteral(key("start"))}) as result`,
    );
    const [fruit, animal] = await categoriesFor(roomId);
    const acceptedLetters: string[] = [];

    // Round 1: match, unique, blank, and one unsubmitted player.
    let accepted = await call(
      `select public.letter_accept(${sqlLiteral(roomId)},
       ${started.snapshot.room.version},
       ${sqlLiteral(started.snapshot.currentRound.candidateLetter)},
       ${sqlLiteral(key("accept"))}, 1) as result`,
    );
    acceptedLetters.push(accepted.snapshot.currentRound.acceptedLetter);
    let version = accepted.snapshot.room.version as number;
    await database.exec(setActor(1));
    let draft = await call(
      `select public.answer_update_draft(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(JSON.stringify({ [fruit]: "éclair", [animal]: "\u{10000}x" }))}::jsonb,
       ${sqlLiteral(key("draft"))}) as result`,
    );
    version = draft.snapshot.room.version as number;
    await database.exec(setActor(2));
    draft = await call(
      `select public.answer_update_draft(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(JSON.stringify({ [fruit]: "Éclair", [animal]: "\u{e000}x" }))}::jsonb,
       ${sqlLiteral(key("draft"))}) as result`,
    );
    version = draft.snapshot.room.version as number;
    await database.exec(setActor(1));
    let submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    version = submitted.snapshot.room.version as number;
    await database.exec(setActor(2));
    submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    version = submitted.snapshot.room.version as number;

    const roundOneReveal = await revealRound(roomId, version);
    expect(roundOneReveal.snapshot.groups).toEqual([
      expect.objectContaining({
        displayValue: "Éclair",
        normalizedValue: "éclair",
        score: 100,
      }),
    ]);
    expect(roundOneReveal.snapshot.categoryScores).toHaveLength(3);
    const hiddenSyncs: unknown[] = [];
    for (const number of [1, 2, 3]) {
      await database.exec(setActor(number));
      const synced = await call(
        `select public.room_sync(${sqlLiteral(roomId)}) as result`,
      );
      hiddenSyncs.push({
        state: synced.snapshot.state,
        index: synced.snapshot.currentRevealIndex,
        groups: synced.snapshot.groups,
        scores: synced.snapshot.categoryScores,
      });
      if (number === 3) {
        expect(JSON.stringify(synced.snapshot)).toContain("Éclair");
        expect(JSON.stringify(synced.snapshot)).not.toContain("\u{10000}x");
      }
    }
    expect(hiddenSyncs[1]).toEqual(hiddenSyncs[0]);
    expect(hiddenSyncs[2]).toEqual(hiddenSyncs[0]);

    await database.exec(setActor(1));
    const roundOneAnimal = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${roundOneReveal.snapshot.room.version}, 1, 0,
       ${sqlLiteral(key("advance"))}) as result`,
    );
    expect(
      roundOneAnimal.snapshot.groups.map(
        (group: Record<string, any>) => group.normalizedValue,
      ),
    ).toEqual(["\u{e000}x", "\u{10000}x"]);
    const roundOneResult = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${roundOneAnimal.snapshot.room.version}, 1, 1,
       ${sqlLiteral(key("advance"))}) as result`,
    );
    expect(roundOneResult.snapshot.state).toBe("round_result");
    expect(
      roundOneResult.snapshot.roundScores.map((entry: any) => entry.score),
    ).toEqual([150, 150, 0]);
    expect(
      roundOneResult.snapshot.leaderboard.map((entry: any) => entry.totalScore),
    ).toEqual([150, 150, 0]);

    // Round 2: accepted-letter exclusion and an empty submitted answer.
    await database.exec(setActor(1));
    let next = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundOneResult.snapshot.room.version}, 1,
       ${sqlLiteral(key("next"))}) as result`,
    );
    expect(next.snapshot.state).toBe("letter_selection");
    expect(acceptedLetters).not.toContain(
      next.snapshot.currentRound.candidateLetter,
    );
    accepted = await call(
      `select public.letter_accept(${sqlLiteral(roomId)},
       ${next.snapshot.room.version},
       ${sqlLiteral(next.snapshot.currentRound.candidateLetter)},
       ${sqlLiteral(key("accept"))}, 2) as result`,
    );
    acceptedLetters.push(accepted.snapshot.currentRound.acceptedLetter);
    version = accepted.snapshot.room.version as number;
    await database.exec(setActor(1));
    draft = await call(
      `select public.answer_update_draft(${sqlLiteral(roomId)}, ${version}, 2,
       ${sqlLiteral(JSON.stringify({ [fruit]: "", [animal]: "Apel" }))}::jsonb,
       ${sqlLiteral(key("draft"))}) as result`,
    );
    version = draft.snapshot.room.version as number;
    await database.exec(setActor(1));
    submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 2,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    version = submitted.snapshot.room.version as number;
    await database.exec(setActor(2));
    submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 2,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    version = submitted.snapshot.room.version as number;
    await database.exec(setActor(3));
    submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 2,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    const roundTwoResult = await finishReveal(
      roomId,
      2,
      await revealRound(roomId, submitted.snapshot.room.version),
    );
    expect(roundTwoResult.snapshot.roundScores[0]?.score).toBe(50);

    // Round 3 completes the configured game with no rematch transition.
    await database.exec(setActor(1));
    next = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundTwoResult.snapshot.room.version}, 2,
       ${sqlLiteral(key("next"))}) as result`,
    );
    expect(next.snapshot.state).toBe("letter_selection");
    expect(acceptedLetters).not.toContain(
      next.snapshot.currentRound.candidateLetter,
    );
    accepted = await call(
      `select public.letter_accept(${sqlLiteral(roomId)},
       ${next.snapshot.room.version},
       ${sqlLiteral(next.snapshot.currentRound.candidateLetter)},
       ${sqlLiteral(key("accept"))}, 3) as result`,
    );
    acceptedLetters.push(accepted.snapshot.currentRound.acceptedLetter);
    version = accepted.snapshot.room.version as number;
    await database.exec(setActor(1));
    submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 3,
       ${sqlLiteral(key("submit"))}) as result`,
    );
    const roundThreeResult = await finishReveal(
      roomId,
      3,
      await revealRound(roomId, submitted.snapshot.room.version),
    );
    await database.exec(setActor(1));
    const finalKey = key("final");
    const final = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundThreeResult.snapshot.room.version}, 3,
       ${sqlLiteral(finalKey)}) as result`,
    );
    expect(final.snapshot.state).toBe("final_result");
    expect(new Set(acceptedLetters).size).toBe(3);
    expect(final.snapshot.leaderboard).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ totalScore: expect.any(Number) }),
      ]),
    );

    const duplicate = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundThreeResult.snapshot.room.version}, 3,
       ${sqlLiteral(finalKey)}) as result`,
    );
    expect(duplicate.replayed).toBe(true);
    const roundCount = await database.query<{ count: number }>(
      `select count(*)::integer as count from public.rounds where room_id = ${sqlLiteral(roomId)}`,
    );
    expect(roundCount.rows[0]?.count).toBe(3);
  });

  it("guards host-only commands, freezes retry state, and leaves browser writes denied", async () => {
    await database.exec(setActor(1));
    const created = await call(
      `select public.room_create('Guard Host', 1, '["Buah", "Hewan"]'::jsonb,
       ${sqlLiteral(key("create"))}) as result`,
    );
    const roomId = created.roomId as string;
    await database.exec(setActor(2));
    let joined = await call(
      `select public.room_join(${sqlLiteral(created.snapshot.room.code)}, 'Guard Two',
       ${sqlLiteral(key("join"))}) as result`,
    );
    await database.exec(setActor(1));
    let started = await call(
      `select public.room_start(${sqlLiteral(roomId)}, ${joined.snapshot.room.version},
       ${sqlLiteral(key("start"))}) as result`,
    );
    await database.exec(setActor(2));
    const nonHostReveal = await call(
      `select public.round_reveal(${sqlLiteral(roomId)},
       ${started.snapshot.room.version}, 1, ${sqlLiteral(key("bad-reveal"))}) as result`,
    );
    expect(nonHostReveal.error.code).toBe("NOT_HOST");

    await database.exec(setActor(1));
    const accepted = await call(
      `select public.letter_accept(${sqlLiteral(roomId)},
       ${started.snapshot.room.version},
       ${sqlLiteral(started.snapshot.currentRound.candidateLetter)},
       ${sqlLiteral(key("accept"))}, 1) as result`,
    );
    const [fruit, animal] = await categoriesFor(roomId);
    let version = accepted.snapshot.room.version as number;
    const drafted = await call(
      `select public.answer_update_draft(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(JSON.stringify({ [fruit]: "Apel", [animal]: "Anoa" }))}::jsonb,
       ${sqlLiteral(key("ordered-draft"))}) as result`,
    );
    version = drafted.snapshot.room.version as number;
    const submitted = await call(
      `select public.answer_submit(${sqlLiteral(roomId)}, ${version}, 1,
       ${sqlLiteral(key("ordered-submit"))}) as result`,
    );
    version = submitted.snapshot.room.version as number;
    const revealKey = key("replay-reveal");
    const revealed = await call(
      `select public.round_reveal(${sqlLiteral(roomId)},
       ${version}, 1,
       ${sqlLiteral(revealKey)}) as result`,
    );
    const replay = await call(
      `select public.round_reveal(${sqlLiteral(roomId)},
       ${version}, 1,
       ${sqlLiteral(revealKey)}) as result`,
    );
    expect(replay.replayed).toBe(true);
    expect(revealed.snapshot.room.version).toBeGreaterThan(version);
    expect(revealed.snapshot.groups).toEqual([
      expect.objectContaining({ displayValue: "Apel", score: 50 }),
    ]);

    await database.exec(setActor(2));
    const lateSubmit = await call(
      `select public.answer_submit(${sqlLiteral(roomId)},
       ${revealed.snapshot.room.version}, 1,
       ${sqlLiteral(key("late-submit"))}) as result`,
    );
    expect(lateSubmit.error.code).toBe("SUBMISSION_LOCKED");

    await database.exec(setActor(1));
    const staleReveal = await call(
      `select public.round_reveal(${sqlLiteral(roomId)},
       ${accepted.snapshot.room.version}, 1,
       ${sqlLiteral(key("stale-reveal"))}) as result`,
    );
    expect(staleReveal.error.code).toBe("STALE_STATE");

    await database.exec(setActor(2));
    const nonHostAdvance = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${revealed.snapshot.room.version}, 1, 0,
       ${sqlLiteral(key("bad-advance"))}) as result`,
    );
    expect(nonHostAdvance.error.code).toBe("NOT_HOST");

    await database.exec(setActor(1));
    const advanceKey = key("replay-advance");
    const advanced = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${revealed.snapshot.room.version}, 1, 0,
       ${sqlLiteral(advanceKey)}) as result`,
    );
    expect(advanced.ok).toBe(true);
    const replayedAdvance = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${revealed.snapshot.room.version}, 1, 0,
       ${sqlLiteral(advanceKey)}) as result`,
    );
    expect(replayedAdvance.replayed).toBe(true);
    const staleAdvance = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${revealed.snapshot.room.version}, 1, 0,
       ${sqlLiteral(key("stale-advance"))}) as result`,
    );
    expect(staleAdvance.error.code).toBe("STALE_STATE");

    const roundResult = await call(
      `select public.reveal_next_category(${sqlLiteral(roomId)},
       ${advanced.snapshot.room.version}, 1, 1,
       ${sqlLiteral(key("finish-reveal"))}) as result`,
    );
    expect(roundResult.snapshot.state).toBe("round_result");

    await database.exec(setActor(2));
    const nonHostNext = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundResult.snapshot.room.version}, 1,
       ${sqlLiteral(key("bad-next"))}) as result`,
    );
    expect(nonHostNext.error.code).toBe("NOT_HOST");

    await database.exec(setActor(1));
    const staleNext = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${advanced.snapshot.room.version}, 1,
       ${sqlLiteral(key("stale-next"))}) as result`,
    );
    expect(staleNext.error.code).toBe("STALE_STATE");
    const nextKey = key("replay-next");
    const final = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundResult.snapshot.room.version}, 1,
       ${sqlLiteral(nextKey)}) as result`,
    );
    const replayedNext = await call(
      `select public.round_next(${sqlLiteral(roomId)},
       ${roundResult.snapshot.room.version}, 1,
       ${sqlLiteral(nextKey)}) as result`,
    );
    expect(final.snapshot.state).toBe("final_result");
    expect(replayedNext.replayed).toBe(true);

    await database.exec(setActor(1));
    await expect(
      database.exec(
        `set role authenticated; update public.answers set score = 999`,
      ),
    ).rejects.toThrow();
    await database.exec("reset role");
    const frozenScores = await database.query<{ score: number | null }>(`
      select score from public.answers a
      join public.submissions s on s.id = a.submission_id
      where s.room_id = ${sqlLiteral(roomId)}
    `);
    expect(frozenScores.rows.every((row) => row.score !== 999)).toBe(true);

    await database.exec(
      "grant select on public.players, public.submissions, public.answers to authenticated",
    );
    await database.exec(setActor(2));
    await database.exec("set role authenticated");
    const hiddenAnswers = await database.query<{
      count: number;
      values: string[];
    }>(
      `select count(*)::integer as count,
              array_agg(a.raw_value order by a.raw_value) as values
       from public.answers a
       join public.submissions s on s.id = a.submission_id
       where s.room_id = ${sqlLiteral(roomId)}`,
    );
    await database.exec("reset role");
    expect(hiddenAnswers.rows[0]).toEqual({ count: 2, values: ["", ""] });
    await database.exec(setActor(1));
    await database.exec("set role authenticated");
    const ownAnswers = await database.query<{
      count: number;
      values: string[];
    }>(
      `select count(*)::integer as count,
              array_agg(a.raw_value order by a.raw_value) as values
       from public.answers a
       join public.submissions s on s.id = a.submission_id
       where s.room_id = ${sqlLiteral(roomId)}`,
    );
    await database.exec("reset role");
    expect(ownAnswers.rows[0]).toEqual({
      count: 2,
      values: ["Anoa", "Apel"],
    });
    await database.exec(
      "revoke select on public.players, public.submissions, public.answers from authenticated",
    );

    const privileges = await database.query<{
      function_name: string;
      can_execute: boolean;
      table_can_update: boolean;
    }>(`
      select p.proname as function_name,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as can_execute,
        has_table_privilege('authenticated', 'public.answers', 'UPDATE') as table_can_update
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('round_reveal', 'reveal_next_category', 'round_next')
      order by p.proname
    `);
    expect(privileges.rows).toEqual([
      {
        function_name: "reveal_next_category",
        can_execute: true,
        table_can_update: false,
      },
      {
        function_name: "round_next",
        can_execute: true,
        table_can_update: false,
      },
      {
        function_name: "round_reveal",
        can_execute: true,
        table_can_update: false,
      },
    ]);
  });
});
