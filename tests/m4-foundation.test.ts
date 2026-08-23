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

describe("M4 authoritative drafts and immutable submissions", () => {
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
    await database.exec(migration("0005_m4_answering.sql"));
    for (let number = 1; number <= 4; number += 1) {
      await database.exec(
        `insert into auth.users (id) values ('${actorId(number)}')`,
      );
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("recovers private drafts for three contexts and freezes one submission per player", async () => {
    await database.exec(setActor(1));
    const created = await database.query<ResultRow>(`
      select public.room_create('Host', 1, '["Buah", "Hewan"]'::jsonb, 'm4-create') as result
    `);
    const createdResult = resultOf(created.rows[0]?.result);
    const roomId = createdResult.roomId as string;
    const roomCode = resultOf(createdResult.snapshot).room.code as string;

    await database.exec(setActor(2));
    const joinedTwo = await database.query<ResultRow>(`
      select public.room_join(${sqlLiteral(roomCode)}, 'Player Two', 'm4-join-two') as result
    `);
    const versionAfterTwo = resultOf(joinedTwo.rows[0]?.result).snapshot.room
      .version as number;
    await database.exec(setActor(3));
    const joinedThree = await database.query<ResultRow>(`
      select public.room_join(${sqlLiteral(roomCode)}, 'Player Three', 'm4-join-three') as result
    `);
    const versionAfterThree = resultOf(joinedThree.rows[0]?.result).snapshot
      .room.version as number;

    await database.exec(setActor(1));
    const started = await database.query<ResultRow>(`
      select public.room_start(${sqlLiteral(roomId)}, ${versionAfterThree}, 'm4-start') as result
    `);
    const startedResult = resultOf(started.rows[0]?.result);
    const candidate = startedResult.snapshot.currentRound
      .candidateLetter as string;
    const selectionVersion = startedResult.snapshot.room.version as number;
    const accepted = await database.query<ResultRow>(`
      select public.letter_accept(
        ${sqlLiteral(roomId)}, ${selectionVersion}, ${sqlLiteral(candidate)},
        'm4-accept', 1
      ) as result
    `);
    const answering = resultOf(accepted.rows[0]?.result);
    const answeringVersion = answering.snapshot.room.version as number;
    const categories = await database.query<{
      id: string;
      sort_order: number;
    }>(`
      select id, sort_order from public.categories
      where room_id = ${sqlLiteral(roomId)} order by sort_order
    `);
    const fruit = categories.rows[0]?.id;
    const animal = categories.rows[1]?.id;
    if (fruit === undefined || animal === undefined) {
      throw new Error("Expected two categories");
    }

    await database.exec(setActor(1));
    const hostDraft = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomId)}, ${answeringVersion}, 1,
        ${sqlLiteral(JSON.stringify({ [fruit]: "  <b>Apel  Manis</b>  " }))}::jsonb,
        'm4-host-draft'
      ) as result
    `);
    const hostDraftResult = resultOf(hostDraft.rows[0]?.result);
    expect(hostDraftResult).toMatchObject({
      ok: true,
      snapshot: {
        state: "answering",
        ownSubmission: {
          status: "draft",
          answers: expect.arrayContaining([
            {
              categoryId: fruit,
              rawValue: "  <b>Apel  Manis</b>  ",
              normalizedValue: "<b>apel manis</b>",
            },
          ]),
        },
      },
    });
    const afterHostDraftVersion = hostDraftResult.snapshot.room
      .version as number;

    await database.exec(setActor(2));
    const playerTwoDraft = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomId)}, ${afterHostDraftVersion}, 1,
        ${sqlLiteral(JSON.stringify({ [fruit]: "apel manis", [animal]: "" }))}::jsonb,
        'm4-two-draft'
      ) as result
    `);
    const playerTwoDraftResult = resultOf(playerTwoDraft.rows[0]?.result);
    expect(playerTwoDraftResult.snapshot.ownSubmission.answers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          categoryId: fruit,
          rawValue: "apel manis",
          normalizedValue: "apel manis",
        }),
        expect.objectContaining({
          categoryId: animal,
          rawValue: "",
          normalizedValue: "",
        }),
      ]),
    );
    const afterTwoDraftVersion = playerTwoDraftResult.snapshot.room
      .version as number;

    await database.exec(setActor(3));
    const playerThreeDraft = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomId)}, ${afterTwoDraftVersion}, 1,
        ${sqlLiteral(JSON.stringify({ [fruit]: "Banana", [animal]: "Kucing" }))}::jsonb,
        'm4-three-draft'
      ) as result
    `);
    const playerThreeDraftResult = resultOf(playerThreeDraft.rows[0]?.result);
    const afterThreeDraftVersion = playerThreeDraftResult.snapshot.room
      .version as number;

    // Each authenticated context can recover its own draft, while a different
    // member receives only submission status and never another answer value.
    for (const [actorNumber, expectedRaw, expectedNormalized] of [
      [1, "  <b>Apel  Manis</b>  ", "<b>apel manis</b>"],
      [2, "apel manis", "apel manis"],
      [3, "Banana", "banana"],
    ] as const) {
      await database.exec(setActor(actorNumber));
      const sync = await database.query<ResultRow>(
        `select public.room_sync(${sqlLiteral(roomId)}) as result`,
      );
      const syncResult = resultOf(sync.rows[0]?.result);
      expect(syncResult.snapshot.state).toBe("answering");
      expect(
        syncResult.snapshot.ownSubmission.answers.find(
          (answer: { categoryId: string }) => answer.categoryId === fruit,
        ),
      ).toMatchObject({
        rawValue: expectedRaw,
        normalizedValue: expectedNormalized,
      });
      const { ownSubmission: _ownSubmission, ...memberSnapshot } =
        syncResult.snapshot;
      const serialized = JSON.stringify(memberSnapshot);
      for (const hiddenAnswer of [
        "  <b>Apel  Manis</b>  ",
        "<b>apel manis</b>",
        "apel manis",
        "Banana",
        "banana",
        "Kucing",
      ]) {
        expect(serialized).not.toContain(hiddenAnswer);
      }
    }

    await database.exec(setActor(1));
    const hostSubmit = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${afterThreeDraftVersion}, 1, 'm4-host-submit'
      ) as result
    `);
    const hostSubmitResult = resultOf(hostSubmit.rows[0]?.result);
    expect(hostSubmitResult.snapshot.ownSubmission.status).toBe("submitted");
    const afterHostSubmitVersion = hostSubmitResult.snapshot.room
      .version as number;

    const hostReplay = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${afterThreeDraftVersion}, 1, 'm4-host-submit'
      ) as result
    `);
    expect(resultOf(hostReplay.rows[0]?.result)).toMatchObject({
      ok: true,
      replayed: true,
      snapshot: { ownSubmission: { status: "submitted" } },
    });

    const changedKey = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${afterHostSubmitVersion}, 1, 'm4-host-draft'
      ) as result
    `);
    expect(resultOf(changedKey.rows[0]?.result).error.code).toBe(
      "IDEMPOTENCY_KEY_REUSED",
    );

    await database.exec(setActor(2));
    const playerTwoSubmit = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${afterHostSubmitVersion}, 1, 'm4-two-submit'
      ) as result
    `);
    const afterTwoSubmitVersion = resultOf(playerTwoSubmit.rows[0]?.result)
      .snapshot.room.version as number;

    await database.exec(setActor(3));
    const playerThreeSubmit = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${afterTwoSubmitVersion}, 1, 'm4-three-submit'
      ) as result
    `);
    expect(
      resultOf(playerThreeSubmit.rows[0]?.result).snapshot.ownSubmission.status,
    ).toBe("submitted");

    const counts = await database.query<{
      submissions: number;
      answers: number;
    }>(`
      select
        (select count(*)::integer from public.submissions where round_id = (
          select id from public.rounds where room_id = ${sqlLiteral(roomId)} and round_number = 1
        )) as submissions,
        (select count(*)::integer from public.answers where room_id = ${sqlLiteral(roomId)}) as answers
    `);
    expect(counts.rows[0]).toEqual({ submissions: 3, answers: 6 });
  });

  it("validates length atomically, permits empty answers, and rejects late edits", async () => {
    await database.exec(setActor(1));
    const created = await database.query<ResultRow>(`
      select public.room_create('Second Host', 1, '["Buah", "Hewan"]'::jsonb, 'm4-second-create') as result
    `);
    const createdResult = resultOf(created.rows[0]?.result);
    const roomId = createdResult.roomId as string;
    const roomCode = createdResult.snapshot.room.code as string;
    await database.exec(setActor(2));
    const joined = await database.query<ResultRow>(`
      select public.room_join(${sqlLiteral(roomCode)}, 'Second Player', 'm4-second-join') as result
    `);
    const lobbyVersion = resultOf(joined.rows[0]?.result).snapshot.room
      .version as number;
    await database.exec(setActor(1));
    const started = await database.query<ResultRow>(`
      select public.room_start(${sqlLiteral(roomId)}, ${lobbyVersion}, 'm4-second-start') as result
    `);
    const startedResult = resultOf(started.rows[0]?.result);
    const accepted = await database.query<ResultRow>(`
      select public.letter_accept(
        ${sqlLiteral(roomId)}, ${startedResult.snapshot.room.version},
        ${sqlLiteral(startedResult.snapshot.currentRound.candidateLetter)},
        'm4-second-accept', 1
      ) as result
    `);
    const acceptedResult = resultOf(accepted.rows[0]?.result);
    const roomRow = {
      id: roomId,
      version: acceptedResult.snapshot.room.version as number,
    };
    const submission = await database.query<{
      player_id: string;
      category_id: string;
    }>(`
      select s.player_id, a.category_id
      from public.submissions s join public.answers a on a.submission_id = s.id
      where s.room_id = ${sqlLiteral(roomRow.id)} order by s.created_at, a.created_at limit 1
    `);
    const row = submission.rows[0];
    if (row === undefined) throw new Error("Expected answer");

    await database.exec(setActor(1));
    const tooLong = "x".repeat(81);
    const invalid = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomRow.id)}, ${roomRow.version}, 1,
        ${sqlLiteral(JSON.stringify({ [row.category_id]: tooLong }))}::jsonb,
        'm4-too-long'
      ) as result
    `);
    expect(resultOf(invalid.rows[0]?.result).error).toMatchObject({
      code: "INVALID_ANSWER",
    });
    const unchanged = await database.query<{
      version: number;
      raw_value: string;
    }>(`
      select rm.version, a.raw_value
      from public.rooms rm
      join public.answers a on a.room_id = rm.id
      where rm.id = ${sqlLiteral(roomRow.id)} and a.category_id = ${sqlLiteral(row.category_id)}
      limit 1
    `);
    expect(unchanged.rows[0]?.version).toBe(roomRow.version);
    expect(unchanged.rows[0]?.raw_value).toBe("");

    const malformed = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomRow.id)}, ${roomRow.version}, 1,
        '{"not-a-category":"value"}'::jsonb,
        'm4-malformed-category'
      ) as result
    `);
    expect(resultOf(malformed.rows[0]?.result).error.code).toBe(
      "INVALID_ANSWER",
    );

    const empty = await database.query<ResultRow>(`
      select public.answer_update_draft(
        ${sqlLiteral(roomRow.id)}, ${roomRow.version}, 1,
        ${sqlLiteral(JSON.stringify({ [row.category_id]: "" }))}::jsonb,
        'm4-empty'
      ) as result
    `);
    expect(
      resultOf(empty.rows[0]?.result).snapshot.ownSubmission.answers,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ categoryId: row.category_id, rawValue: "" }),
      ]),
    );
    const afterEmpty = resultOf(empty.rows[0]?.result).snapshot.room
      .version as number;

    await database.exec(`
      update public.rounds
      set status = 'reveal', scores_frozen = true
      where room_id = ${sqlLiteral(roomRow.id)} and round_number = 1;
      update public.rooms
      set state = 'reveal', current_reveal_index = 0, version = version + 1
      where id = ${sqlLiteral(roomRow.id)};
    `);
    const late = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomRow.id)}, ${afterEmpty + 1}, 1, 'm4-late-submit'
      ) as result
    `);
    expect(resultOf(late.rows[0]?.result).error.code).toBe("SUBMISSION_LOCKED");
  });

  it("keeps direct browser reads and writes of answer rows denied", async () => {
    const room = await database.query<{
      id: string;
      version: number;
      current_round_number: number;
    }>("select id, version, current_round_number from public.rooms limit 1");
    const roomId = room.rows[0]?.id;
    const roomVersion = room.rows[0]?.version;
    const roundNumber = room.rows[0]?.current_round_number;
    if (
      roomId === undefined ||
      roomVersion === undefined ||
      roundNumber === null
    ) {
      throw new Error("Expected room");
    }

    await database.exec(setActor(2));
    await database.exec("set role authenticated");
    const roleBoundMutation = await database.query<ResultRow>(`
      select public.answer_submit(
        ${sqlLiteral(roomId)}, ${roomVersion}, ${roundNumber}, 'm4-role-submit'
      ) as result
    `);
    expect(resultOf(roleBoundMutation.rows[0]?.result).error.code).toBe(
      "SUBMISSION_LOCKED",
    );
    await expect(
      database.query(
        `select raw_value from public.answers where room_id = ${sqlLiteral(roomId)}`,
      ),
    ).rejects.toThrow();
    await expect(
      database.exec(
        `update public.answers set raw_value = 'intruder' where room_id = ${sqlLiteral(roomId)}`,
      ),
    ).rejects.toThrow();
    await database.exec("reset role");

    const privileges = await database.query<{
      function_name: string;
      can_execute: boolean;
      table_can_select: boolean;
      table_can_update: boolean;
    }>(`
      select p.proname as function_name,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as can_execute,
        has_table_privilege('authenticated', 'public.answers', 'SELECT') as table_can_select,
        has_table_privilege('authenticated', 'public.answers', 'UPDATE') as table_can_update
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('answer_update_draft', 'answer_submit')
      order by p.proname
    `);
    expect(privileges.rows).toEqual([
      {
        function_name: "answer_submit",
        can_execute: true,
        table_can_select: false,
        table_can_update: false,
      },
      {
        function_name: "answer_update_draft",
        can_execute: true,
        table_can_select: false,
        table_can_update: false,
      },
    ]);
  });
});
