-- M4 secret answering, server-side drafts, and immutable submissions.
-- Browser roles keep no direct answer/submission write path; both mutations
-- lock the room and resolve the actor from auth.uid() inside one transaction.

begin;

alter table public.room_command_receipts
  drop constraint if exists room_command_receipts_command_type_check;
alter table public.room_command_receipts
  add constraint room_command_receipts_command_type_check
  check (command_type in (
    'room.create', 'room.join', 'game.start',
    'letter.reshuffle', 'letter.accept',
    'answer.update_draft', 'answer.submit'
  ));

-- Keep provider normalization identical to the domain rule for spaces, tabs,
-- and other whitespace while preserving the raw value separately.
create or replace function public.normalize_room_text(value text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(regexp_replace(
    regexp_replace(value, '^\s+|\s+$', '', 'g'),
    '\s+', ' ', 'g'
  ));
$$;

create or replace function public.m3_client_error(error_code text)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
begin
  return jsonb_build_object(
    'code', error_code,
    'message', case error_code
      when 'UNAUTHENTICATED' then 'Your anonymous session is not available. Start or join again.'
      when 'ROOM_NOT_FOUND' then 'That room could not be found.'
      when 'ROOM_FULL' then 'That room is full.'
      when 'ROOM_EXPIRED' then 'That room has expired. Create or join another room.'
      when 'ROOM_CLOSED' then 'That room is closed.'
      when 'GAME_ALREADY_STARTED' then 'This game has already started and cannot accept new players.'
      when 'NOT_ROOM_MEMBER' then 'You are not a member of this room.'
      when 'NOT_HOST' then 'Only the Game Master can do that.'
      when 'INVALID_STATE' then 'That action is not available right now.'
      when 'STALE_STATE' then 'This screen is out of date. Refresh the room and try again.'
      when 'CURRENT_ROUND_MISMATCH' then 'This command targets an old round. Refresh the room.'
      when 'MIN_PLAYERS_REQUIRED' then 'At least two players are required to start.'
      when 'PLAYER_NAME_TAKEN' then 'That display name is already in use in this room.'
      when 'PLAYER_ALREADY_IN_ROOM' then 'This anonymous session is already in the room.'
      when 'INVALID_PLAYER_NAME' then 'Display name must be 1–20 characters.'
      when 'INVALID_CATEGORY' then 'Categories must be unique and 1–30 characters.'
      when 'INVALID_ROUND_COUNT' then 'Rounds must be between 1 and 10.'
      when 'LETTER_ALREADY_USED' then 'That letter was already accepted in this game.'
      when 'NO_ELIGIBLE_LETTER' then 'No eligible letter is available. Try again after configuration is refreshed.'
      when 'INVALID_ANSWER' then 'Each answer must be plain text of at most 80 characters.'
      when 'SUBMISSION_LOCKED' then 'This submission is already final or the round is revealed.'
      when 'ROUND_ALREADY_REVEALED' then 'This round has already been revealed.'
      when 'SESSION_LOST' then 'Your anonymous session was lost. Create or join a room again.'
      when 'IDEMPOTENCY_KEY_REUSED' then 'That retry key was already used for a different command.'
      when 'INVALID_COMMAND' then 'That command is invalid.'
      when 'NOT_IMPLEMENTED' then 'Game start will be available in the next milestone.'
      when 'SERVICE_UNAVAILABLE' then 'The game service is temporarily unavailable. Try again.'
      else 'That action is not available right now.'
    end,
    'retryable', error_code in (
      'STALE_STATE', 'CURRENT_ROUND_MISMATCH', 'NO_ELIGIBLE_LETTER',
      'SERVICE_UNAVAILABLE'
    )
  );
end;
$$;

create or replace function public.m4_failure(error_code text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select public.m3_failure(error_code);
$$;

create or replace function public.m4_receipt_fingerprint(
  command_type text,
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  p_answers jsonb
)
returns text
language sql
immutable
set search_path = public
as $$
  select md5(jsonb_build_object(
    'type', command_type,
    'roomId', target_room_id,
    'expectedVersion', expected_version,
    'expectedRoundNumber', expected_round_number,
    'answers', p_answers
  )::text);
$$;

revoke all on function public.m4_failure(text) from public, anon, authenticated;
revoke all on function public.m4_receipt_fingerprint(text, uuid, bigint, integer, jsonb)
  from public, anon, authenticated;
revoke all on table public.submissions, public.answers
  from public, anon, authenticated;

create or replace function public.answer_update_draft(
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  p_answers jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_id uuid := auth.uid();
  room_row public.rooms%rowtype;
  actor_player public.players%rowtype;
  round_row public.rounds%rowtype;
  submission_row public.submissions%rowtype;
  existing_receipt public.room_command_receipts%rowtype;
  answer_key text;
  answer_value jsonb;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m4_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_round_number is null
     or expected_round_number < 1
     or p_answers is null
     or jsonb_typeof(p_answers) <> 'object'
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m4_failure('INVALID_COMMAND');
  end if;

  -- Serialize retries for one authenticated actor/key before inspecting the
  -- receipt. The receipt is outside the room lifecycle and is replay-safe.
  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m4_receipt_fingerprint(
    'answer.update_draft', target_room_id, expected_version,
    expected_round_number, p_answers
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m4_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  -- The room lock is the optimistic-version and submit/reveal ordering
  -- boundary. A reveal that commits first changes this state before submit can
  -- pass its guard; a submit that commits first is visible to reveal.
  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m4_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m4_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m4_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m4_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m4_failure('NOT_ROOM_MEMBER');
  end if;
  if room_row.version <> expected_version then
    return public.m4_failure('STALE_STATE');
  end if;
  if room_row.current_round_number <> expected_round_number then
    return public.m4_failure('CURRENT_ROUND_MISMATCH');
  end if;
  if room_row.state <> 'answering' then
    if room_row.state in ('reveal', 'round_result', 'final_result') then
      return public.m4_failure('SUBMISSION_LOCKED');
    end if;
    return public.m4_failure('INVALID_STATE');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'answering' or round_row.scores_frozen then
    return public.m4_failure('SUBMISSION_LOCKED');
  end if;

  select * into submission_row
  from public.submissions
  where room_id = room_row.id
    and round_id = round_row.id
    and player_id = actor_player.id
  for update;
  if not found then
    return public.m4_failure('INVALID_STATE');
  end if;
  if submission_row.status = 'submitted' then
    return public.m4_failure('SUBMISSION_LOCKED');
  end if;

  -- Validate every input before changing an answer. Unknown categories,
  -- non-string JSON values, missing answer rows, and overlong text all fail
  -- with the same stable client-safe code and leave the transaction untouched.
  for answer_key, answer_value in
    select key, value from jsonb_each(p_answers)
  loop
    if answer_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or jsonb_typeof(answer_value) <> 'string'
       or char_length(answer_value #>> '{}') > 80
       then
      return public.m4_failure('INVALID_ANSWER');
    end if;
    if not exists (
      select 1
      from public.categories c
      where c.id = answer_key::uuid and c.room_id = room_row.id
    ) or not exists (
      select 1
      from public.answers a
      where a.submission_id = submission_row.id
        and a.category_id = answer_key::uuid
    ) then
      return public.m4_failure('INVALID_ANSWER');
    end if;
  end loop;

  update public.answers a
  set raw_value = input_answers.raw_value,
      normalized_value = public.normalize_room_text(input_answers.raw_value),
      score = null,
      updated_at = now()
  from (
    select key::uuid as category_id, value #>> '{}' as raw_value
    from jsonb_each(p_answers)
  ) input_answers
  where a.submission_id = submission_row.id
    and a.category_id = input_answers.category_id;

  update public.submissions
  set updated_at = now()
  where id = submission_row.id;

  update public.rooms
  set updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M4 snapshot unavailable';
  end if;
  result := jsonb_build_object(
    'ok', true,
    'kind', 'snapshot',
    'replayed', false,
    'roomId', room_row.id,
    'actorPlayerId', actor_player.id,
    'snapshot', sync_result -> 'snapshot'
  );
  insert into public.room_command_receipts (
    auth_user_id, idempotency_key, command_type, fingerprint, room_id, result
  ) values (
    actor_id, p_idempotency_key, 'answer.update_draft', fingerprint,
    room_row.id, result
  );
  return result;
end;
$$;

create or replace function public.answer_submit(
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_id uuid := auth.uid();
  room_row public.rooms%rowtype;
  actor_player public.players%rowtype;
  round_row public.rounds%rowtype;
  submission_row public.submissions%rowtype;
  existing_receipt public.room_command_receipts%rowtype;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m4_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_round_number is null
     or expected_round_number < 1
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m4_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m4_receipt_fingerprint(
    'answer.submit', target_room_id, expected_version,
    expected_round_number, null
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m4_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m4_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m4_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m4_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m4_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m4_failure('NOT_ROOM_MEMBER');
  end if;
  if room_row.version <> expected_version then
    return public.m4_failure('STALE_STATE');
  end if;
  if room_row.current_round_number <> expected_round_number then
    return public.m4_failure('CURRENT_ROUND_MISMATCH');
  end if;
  if room_row.state <> 'answering' then
    if room_row.state in ('reveal', 'round_result', 'final_result') then
      return public.m4_failure('SUBMISSION_LOCKED');
    end if;
    return public.m4_failure('INVALID_STATE');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'answering' or round_row.scores_frozen then
    return public.m4_failure('SUBMISSION_LOCKED');
  end if;

  select * into submission_row
  from public.submissions
  where room_id = room_row.id
    and round_id = round_row.id
    and player_id = actor_player.id
  for update;
  if not found then
    return public.m4_failure('INVALID_STATE');
  end if;
  if submission_row.status = 'submitted' then
    return public.m4_failure('SUBMISSION_LOCKED');
  end if;

  update public.submissions
  set status = 'submitted',
      submitted_at = now(),
      updated_at = now()
  where id = submission_row.id and status = 'draft';

  update public.rooms
  set updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M4 snapshot unavailable';
  end if;
  result := jsonb_build_object(
    'ok', true,
    'kind', 'snapshot',
    'replayed', false,
    'roomId', room_row.id,
    'actorPlayerId', actor_player.id,
    'snapshot', sync_result -> 'snapshot'
  );
  insert into public.room_command_receipts (
    auth_user_id, idempotency_key, command_type, fingerprint, room_id, result
  ) values (
    actor_id, p_idempotency_key, 'answer.submit', fingerprint,
    room_row.id, result
  );
  return result;
end;
$$;

revoke all on function public.answer_update_draft(uuid, bigint, integer, jsonb, text)
  from public, anon;
revoke all on function public.answer_submit(uuid, bigint, integer, text)
  from public, anon;
grant execute on function public.answer_update_draft(uuid, bigint, integer, jsonb, text)
  to authenticated;
grant execute on function public.answer_submit(uuid, bigint, integer, text)
  to authenticated;

commit;
