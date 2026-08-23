-- M3 authoritative round creation and letter selection.
-- All gameplay mutations stay behind SECURITY DEFINER RPCs. The browser only
-- receives the state-aware room_sync projection.

begin;

alter table public.rooms
  add column if not exists accepted_letters text[] not null default '{}';

alter table public.rounds
  add column if not exists selection_cycle integer not null default 0,
  add column if not exists version bigint not null default 0,
  add column if not exists last_command_idempotency_key text;

alter table public.rounds
  drop constraint if exists rounds_selection_cycle_check;
alter table public.rounds
  add constraint rounds_selection_cycle_check check (selection_cycle >= 0);
alter table public.rounds
  drop constraint if exists rounds_version_check;
alter table public.rounds
  add constraint rounds_version_check check (version >= 0);
alter table public.rounds
  drop constraint if exists rounds_last_command_key_check;
alter table public.rounds
  add constraint rounds_last_command_key_check
    check (last_command_idempotency_key is null
      or char_length(trim(last_command_idempotency_key)) between 1 and 128);

-- Preserve accepted letters if this migration is applied to a database that
-- already contains round rows from a pre-M3 fixture.
update public.rooms r
set accepted_letters = coalesce(accepted.letters, '{}'::text[])
from (
  select room_id,
         array_agg(accepted_letter order by round_number)
           filter (where accepted_letter is not null) as letters
  from public.rounds
  group by room_id
) accepted
where r.id = accepted.room_id
  and coalesce(cardinality(r.accepted_letters), 0) = 0;

alter table public.room_command_receipts
  drop constraint if exists room_command_receipts_command_type_check;
alter table public.room_command_receipts
  add constraint room_command_receipts_command_type_check
  check (command_type in (
    'room.create', 'room.join', 'game.start',
    'letter.reshuffle', 'letter.accept'
  ));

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
      when 'ROOM_EXPIRED' then 'That room has expired. Create or join another room.'
      when 'ROOM_CLOSED' then 'That room is closed.'
      when 'NOT_ROOM_MEMBER' then 'You are not a member of this room.'
      when 'NOT_HOST' then 'Only the Game Master can do that.'
      when 'INVALID_STATE' then 'That action is not available right now.'
      when 'STALE_STATE' then 'This screen is out of date. Refresh the room and try again.'
      when 'CURRENT_ROUND_MISMATCH' then 'This command targets an old round. Refresh the room.'
      when 'MIN_PLAYERS_REQUIRED' then 'At least two players are required to start.'
      when 'LETTER_ALREADY_USED' then 'That letter was already accepted in this game.'
      when 'NO_ELIGIBLE_LETTER' then 'No eligible letter is available. Try again after configuration is refreshed.'
      when 'IDEMPOTENCY_KEY_REUSED' then 'That retry key was already used for a different command.'
      when 'INVALID_COMMAND' then 'That command is invalid.'
      when 'SERVICE_UNAVAILABLE' then 'The game service is temporarily unavailable. Try again.'
      else 'That action is not available right now.'
    end,
    'retryable', error_code in ('STALE_STATE', 'CURRENT_ROUND_MISMATCH', 'NO_ELIGIBLE_LETTER', 'SERVICE_UNAVAILABLE')
  );
end;
$$;

create or replace function public.m3_failure(error_code text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object('ok', false, 'error', public.m3_client_error(error_code));
$$;

-- Add the durable round metadata to the already-sanitized selection snapshot.
-- Candidate data is intentionally present only in letter_selection; this
-- wrapper never adds submissions, answers, scores, or receipt identities.
create or replace function public.room_sync(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
  snapshot jsonb;
  round_row public.rounds%rowtype;
begin
  result := public.room_sync_foundation(target_room_id);
  if result ->> 'kind' <> 'snapshot'
     or result -> 'snapshot' ->> 'state' <> 'letter_selection' then
    return result;
  end if;

  select * into round_row
  from public.rounds
  where room_id = target_room_id
    and round_number = (result -> 'snapshot' -> 'room' ->> 'currentRoundNumber')::integer;
  if not found then
    return jsonb_build_object('kind', 'not_found');
  end if;

  snapshot := result -> 'snapshot';
  snapshot := jsonb_set(
    snapshot,
    '{currentRound,selectionCycle}',
    to_jsonb(round_row.selection_cycle),
    true
  );
  snapshot := jsonb_set(
    snapshot,
    '{currentRound,version}',
    to_jsonb(round_row.version),
    true
  );
  return jsonb_set(result, '{snapshot}', snapshot, true);
end;
$$;

-- A single server-resolved pool is used by every M3 command. Q, X, and Z are
-- excluded by the approved abc-5-dasar-v1 decision ledger.
create or replace function public.m3_pool_letters()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array[
    'A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P',
    'R','S','T','U','V','W','Y'
  ]::text[];
$$;

create or replace function public.m3_receipt_fingerprint(
  command_type text,
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  expected_candidate_letter text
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
    'expectedCandidateLetter', expected_candidate_letter
  )::text);
$$;

revoke all on function public.m3_client_error(text) from public, anon, authenticated;
revoke all on function public.m3_failure(text) from public, anon, authenticated;
revoke all on function public.m3_pool_letters() from public, anon, authenticated;
revoke all on function public.m3_receipt_fingerprint(text, uuid, bigint, integer, text)
  from public, anon, authenticated;

-- Start is host-only and lobby-only. The room row lock serializes it with joins
-- and all later selection commands. The receipt lock makes a retry with the
-- same actor/key replay the original result instead of creating another round.
create or replace function public.room_start(
  target_room_id uuid,
  expected_version bigint,
  p_idempotency_key text default null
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
  existing_receipt public.room_command_receipts%rowtype;
  candidate_letter text;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m3_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m3_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m3_receipt_fingerprint(
    'game.start', target_room_id, expected_version, 0, null
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m3_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m3_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m3_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m3_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m3_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m3_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m3_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m3_failure('STALE_STATE');
  end if;
  if room_row.state <> 'lobby' or room_row.current_round_number is not null then
    return public.m3_failure('INVALID_STATE');
  end if;
  if room_row.pool_version <> 'abc-5-dasar-v1' then
    return public.m3_failure('NO_ELIGIBLE_LETTER');
  end if;
  if (select count(*) from public.players where room_id = room_row.id) < 2 then
    return public.m3_failure('MIN_PLAYERS_REQUIRED');
  end if;

  select pool_letter
  into candidate_letter
  from unnest(public.m3_pool_letters()) as available(pool_letter)
  where not (pool_letter = any(coalesce(room_row.accepted_letters, '{}'::text[])))
  order by random()
  limit 1;
  if candidate_letter is null then
    return public.m3_failure('NO_ELIGIBLE_LETTER');
  end if;

  insert into public.rounds (
    id, room_id, round_number, status, candidate_letter,
    accepted_letter, rejected_letters, selection_cycle, version,
    last_command_idempotency_key, current_reveal_index, scores_frozen,
    category_scores, player_scores
  ) values (
    gen_random_uuid(), room_row.id, 1, 'letter_selection', candidate_letter,
    null, '{}'::text[], 0, 0, p_idempotency_key, null, false,
    '{}'::jsonb, '{}'::jsonb
  );

  update public.rooms
  set state = 'letter_selection',
      current_round_number = 1,
      current_reveal_index = null,
      updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M3 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'game.start', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

create or replace function public.letter_reshuffle(
  target_room_id uuid,
  expected_version bigint,
  expected_candidate_letter text,
  p_idempotency_key text,
  expected_round_number integer default null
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
  existing_receipt public.room_command_receipts%rowtype;
  next_candidate text;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m3_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_candidate_letter is null
     or expected_candidate_letter !~ '^[A-PR-WY]$'
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128
     or (expected_round_number is not null and expected_round_number < 1) then
    return public.m3_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m3_receipt_fingerprint(
    'letter.reshuffle', target_room_id, expected_version,
    expected_round_number, expected_candidate_letter
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m3_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m3_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m3_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m3_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m3_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m3_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m3_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m3_failure('STALE_STATE');
  end if;
  if room_row.state <> 'letter_selection' then
    return public.m3_failure('INVALID_STATE');
  end if;
  if expected_round_number is not null
     and room_row.current_round_number <> expected_round_number then
    return public.m3_failure('CURRENT_ROUND_MISMATCH');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'letter_selection' then
    return public.m3_failure('INVALID_STATE');
  end if;
  if round_row.candidate_letter <> expected_candidate_letter then
    return public.m3_failure('STALE_STATE');
  end if;
  if room_row.pool_version <> 'abc-5-dasar-v1' then
    return public.m3_failure('NO_ELIGIBLE_LETTER');
  end if;

  select pool_letter
  into next_candidate
  from unnest(public.m3_pool_letters()) as available(pool_letter)
  where not (pool_letter = any(coalesce(room_row.accepted_letters, '{}'::text[])))
    and not (pool_letter = any(coalesce(round_row.rejected_letters, '{}'::text[])))
    and pool_letter <> round_row.candidate_letter
  order by random()
  limit 1;
  if next_candidate is null then
    return public.m3_failure('NO_ELIGIBLE_LETTER');
  end if;

  update public.rounds
  set rejected_letters = array_append(round_row.rejected_letters, round_row.candidate_letter),
      candidate_letter = next_candidate,
      selection_cycle = round_row.selection_cycle + 1,
      version = round_row.version + 1,
      last_command_idempotency_key = p_idempotency_key,
      updated_at = now()
  where id = round_row.id;

  update public.rooms
  set updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M3 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'letter.reshuffle', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

create or replace function public.letter_accept(
  target_room_id uuid,
  expected_version bigint,
  expected_candidate_letter text,
  p_idempotency_key text,
  expected_round_number integer default null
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
  existing_receipt public.room_command_receipts%rowtype;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m3_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_candidate_letter is null
     or expected_candidate_letter !~ '^[A-PR-WY]$'
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128
     or (expected_round_number is not null and expected_round_number < 1) then
    return public.m3_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m3_receipt_fingerprint(
    'letter.accept', target_room_id, expected_version,
    expected_round_number, expected_candidate_letter
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m3_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m3_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m3_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m3_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m3_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m3_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m3_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m3_failure('STALE_STATE');
  end if;
  if room_row.state <> 'letter_selection' then
    return public.m3_failure('INVALID_STATE');
  end if;
  if expected_round_number is not null
     and room_row.current_round_number <> expected_round_number then
    return public.m3_failure('CURRENT_ROUND_MISMATCH');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'letter_selection' then
    return public.m3_failure('INVALID_STATE');
  end if;
  if round_row.candidate_letter <> expected_candidate_letter then
    return public.m3_failure('STALE_STATE');
  end if;
  if expected_candidate_letter = any(coalesce(room_row.accepted_letters, '{}'::text[])) then
    return public.m3_failure('LETTER_ALREADY_USED');
  end if;
  if room_row.pool_version <> 'abc-5-dasar-v1' then
    return public.m3_failure('NO_ELIGIBLE_LETTER');
  end if;

  update public.rounds
  set accepted_letter = round_row.candidate_letter,
      status = 'answering',
      version = round_row.version + 1,
      last_command_idempotency_key = p_idempotency_key,
      updated_at = now()
  where id = round_row.id;

  insert into public.submissions (
    id, room_id, round_id, player_id, status, created_at, updated_at
  )
  select gen_random_uuid(), room_row.id, round_row.id, p.id,
         'draft', now(), now()
  from public.players p
  where p.room_id = room_row.id
  order by p.joined_order;

  insert into public.answers (
    id, room_id, submission_id, category_id,
    raw_value, normalized_value, score, created_at, updated_at
  )
  select gen_random_uuid(), s.room_id, s.id, c.id,
         '', '', null, now(), now()
  from public.submissions s
  join public.categories c on c.room_id = s.room_id
  where s.room_id = room_row.id and s.round_id = round_row.id;

  update public.rooms
  set accepted_letters = array_append(
        coalesce(accepted_letters, '{}'::text[]), round_row.candidate_letter
      ),
      state = 'answering',
      current_reveal_index = null,
      updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M3 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'letter.accept', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

revoke all on function public.room_sync(uuid) from public, anon;
revoke all on function public.room_start(uuid, bigint, text) from public, anon;
revoke all on function public.letter_reshuffle(uuid, bigint, text, text, integer)
  from public, anon;
revoke all on function public.letter_accept(uuid, bigint, text, text, integer)
  from public, anon;
grant execute on function public.room_sync(uuid) to authenticated;
grant execute on function public.room_start(uuid, bigint, text) to authenticated;
grant execute on function public.letter_reshuffle(uuid, bigint, text, text, integer)
  to authenticated;
grant execute on function public.letter_accept(uuid, bigint, text, text, integer)
  to authenticated;

commit;
