-- M5 reveal, scoring, round results, and final results.
-- Every transition locks the room row, freezes/calculates server-owned scores in
-- the same transaction, and records an actor-scoped receipt before returning a
-- sanitized room_sync projection.

begin;

do $upgrade_room_sync_ordering$
declare
  existing_definition text;
  upgraded_definition text;
begin
  select pg_get_functiondef('public.room_sync_foundation(uuid)'::regprocedure)
  into existing_definition;

  upgraded_definition := replace(
    existing_definition,
    'order by grouped.normalized_value)',
    'order by grouped.normalized_value collate "C")'
  );
  upgraded_definition := replace(
    upgraded_definition,
    'min(a.raw_value) as display_value',
    'min(a.raw_value collate "C") as display_value'
  );
  upgraded_definition := replace(
    upgraded_definition,
    'jsonb_agg(s.player_id order by p.joined_order) as player_ids',
    'jsonb_agg(s.player_id order by p.joined_order, p.id) as player_ids'
  );

  if upgraded_definition = existing_definition
     or upgraded_definition not like '%grouped.normalized_value collate "C"%'
     or upgraded_definition not like '%min(a.raw_value collate "C")%'
     or upgraded_definition not like '%p.joined_order, p.id%' then
    raise exception using message = 'room_sync foundation ordering upgrade unavailable';
  end if;

  execute upgraded_definition;
end;
$upgrade_room_sync_ordering$;

alter table public.room_command_receipts
  drop constraint if exists room_command_receipts_command_type_check;
alter table public.room_command_receipts
  add constraint room_command_receipts_command_type_check
  check (command_type in (
    'room.create', 'room.join', 'game.start',
    'letter.reshuffle', 'letter.accept',
    'answer.update_draft', 'answer.submit',
    'round.reveal', 'reveal.next_category', 'round.next'
  ));

create or replace function public.m5_failure(error_code text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select public.m4_failure(error_code);
$$;

create or replace function public.m5_receipt_fingerprint(
  command_type text,
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  expected_reveal_index integer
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
    'expectedRevealIndex', expected_reveal_index
  )::text);
$$;

revoke all on function public.m5_failure(text) from public, anon, authenticated;
revoke all on function public.m5_receipt_fingerprint(text, uuid, bigint, integer, integer)
  from public, anon, authenticated;

-- Reveal is the freeze boundary. The room lock serializes it against every
-- draft/submit command: a submit committed first is included, while a reveal
-- committed first makes a later submit fail before it can change a row.
create or replace function public.round_reveal(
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
  existing_receipt public.room_command_receipts%rowtype;
  fingerprint text;
  frozen_category_scores jsonb;
  frozen_player_scores jsonb;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m5_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_round_number is null
     or expected_round_number < 1
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m5_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m5_receipt_fingerprint(
    'round.reveal', target_room_id, expected_version,
    expected_round_number, null
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m5_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m5_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m5_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m5_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m5_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m5_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m5_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m5_failure('STALE_STATE');
  end if;
  if room_row.current_round_number <> expected_round_number then
    return public.m5_failure('CURRENT_ROUND_MISMATCH');
  end if;
  if room_row.state <> 'answering' then
    if room_row.state in ('reveal', 'round_result', 'final_result') then
      return public.m5_failure('ROUND_ALREADY_REVEALED');
    end if;
    return public.m5_failure('INVALID_STATE');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found then
    return public.m5_failure('INVALID_STATE');
  end if;
  if round_row.status <> 'answering' or round_row.scores_frozen then
    return public.m5_failure('ROUND_ALREADY_REVEALED');
  end if;

  -- Empty values and every draft/unsubmitted submission receive zero. Counts
  -- contain only submitted, non-empty normalized values, so a shared value is
  -- worth 100 for every member of that normalized group and a unique value 50.
  with value_counts as (
    select a.category_id, a.normalized_value, count(*)::integer as answer_count
    from public.answers a
    join public.submissions s on s.id = a.submission_id
    where s.room_id = room_row.id
      and s.round_id = round_row.id
      and s.status = 'submitted'
      and a.normalized_value <> ''
    group by a.category_id, a.normalized_value
  ), answer_scores as (
    select a.id,
           case
             when s.status = 'submitted' and a.normalized_value <> '' then
               case when coalesce(vc.answer_count, 0) >= 2 then 100 else 50 end
             else 0
           end as score
    from public.answers a
    join public.submissions s on s.id = a.submission_id
    left join value_counts vc
      on vc.category_id = a.category_id
     and vc.normalized_value = a.normalized_value
    where s.room_id = room_row.id
      and s.round_id = round_row.id
  )
  update public.answers a
  set score = answer_scores.score
  from answer_scores
  where a.id = answer_scores.id;

  select coalesce(jsonb_object_agg(category_scores.category_id::text,
                                    category_scores.scores
                                    order by category_scores.sort_order), '{}'::jsonb)
  into frozen_category_scores
  from (
    select c.id as category_id,
           c.sort_order,
           jsonb_object_agg(
             p.id::text,
             coalesce(a.score, 0)
             order by p.joined_order
           ) as scores
    from public.categories c
    cross join public.players p
    left join public.submissions s
      on s.room_id = room_row.id
     and s.round_id = round_row.id
     and s.player_id = p.id
    left join public.answers a
      on a.submission_id = s.id
     and a.category_id = c.id
    where c.room_id = room_row.id
      and p.room_id = room_row.id
    group by c.id, c.sort_order
  ) category_scores;

  select coalesce(jsonb_object_agg(
    player_totals.player_id::text,
    player_totals.score
    order by player_totals.joined_order
  ), '{}'::jsonb)
  into frozen_player_scores
  from (
    select p.id as player_id,
           p.joined_order,
           coalesce(sum(a.score), 0)::integer as score
    from public.players p
    left join public.submissions s
      on s.room_id = room_row.id
     and s.round_id = round_row.id
     and s.player_id = p.id
    left join public.answers a on a.submission_id = s.id
    where p.room_id = room_row.id
    group by p.id, p.joined_order
  ) player_totals;

  update public.rounds
  set status = 'reveal',
      current_reveal_index = 0,
      scores_frozen = true,
      revealed_at = now(),
      category_scores = frozen_category_scores,
      player_scores = frozen_player_scores,
      version = round_row.version + 1,
      last_command_idempotency_key = p_idempotency_key,
      updated_at = now()
  where id = round_row.id;

  update public.players p
  set total_score = p.total_score
      + coalesce((frozen_player_scores ->> p.id::text)::integer, 0)
  where p.room_id = room_row.id;

  update public.rooms
  set state = 'reveal',
      current_reveal_index = 0,
      updated_at = now(),
      last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours',
      version = version + 1
  where id = room_row.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot'
     or sync_result -> 'snapshot' ->> 'state' <> 'reveal' then
    raise exception using message = 'M5 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'round.reveal', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

-- Advance is a versioned host command. The final advance changes the state to
-- round_result in the same transaction instead of exposing a transient index.
create or replace function public.reveal_next_category(
  target_room_id uuid,
  expected_version bigint,
  expected_round_number integer,
  expected_reveal_index integer,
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
  existing_receipt public.room_command_receipts%rowtype;
  category_count integer;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m5_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_round_number is null
     or expected_round_number < 1
     or expected_reveal_index is null
     or expected_reveal_index < 0
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m5_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m5_receipt_fingerprint(
    'reveal.next_category', target_room_id, expected_version,
    expected_round_number, expected_reveal_index
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m5_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m5_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m5_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m5_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m5_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m5_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m5_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m5_failure('STALE_STATE');
  end if;
  if room_row.current_round_number <> expected_round_number then
    return public.m5_failure('CURRENT_ROUND_MISMATCH');
  end if;
  if room_row.state <> 'reveal' then
    return public.m5_failure('INVALID_STATE');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'reveal' or not round_row.scores_frozen then
    return public.m5_failure('INVALID_STATE');
  end if;
  if round_row.current_reveal_index is null
     or round_row.current_reveal_index <> expected_reveal_index then
    return public.m5_failure('STALE_STATE');
  end if;

  select count(*)::integer into category_count
  from public.categories
  where room_id = room_row.id;
  if expected_reveal_index >= category_count then
    return public.m5_failure('STALE_STATE');
  end if;

  if expected_reveal_index + 1 < category_count then
    update public.rounds
    set current_reveal_index = expected_reveal_index + 1,
        version = round_row.version + 1,
        last_command_idempotency_key = p_idempotency_key,
        updated_at = now()
    where id = round_row.id;

    update public.rooms
    set current_reveal_index = expected_reveal_index + 1,
        updated_at = now(),
        last_meaningful_activity_at = now(),
        expires_at = now() + interval '24 hours',
        version = version + 1
    where id = room_row.id;
  else
    update public.rounds
    set status = 'round_result',
        current_reveal_index = null,
        completed_at = now(),
        version = round_row.version + 1,
        last_command_idempotency_key = p_idempotency_key,
        updated_at = now()
    where id = round_row.id;

    update public.rooms
    set state = 'round_result',
        current_reveal_index = null,
        updated_at = now(),
        last_meaningful_activity_at = now(),
        expires_at = now() + interval '24 hours',
        version = version + 1
    where id = room_row.id;
  end if;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M5 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'reveal.next_category', fingerprint,
    room_row.id, result
  );
  return result;
end;
$$;

-- Start the next round from the authoritative M3 selection seam. The final
-- round takes the same host/version/idempotency path but enters final_result
-- without creating another round or any rematch/restart state.
create or replace function public.round_next(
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
  existing_receipt public.room_command_receipts%rowtype;
  next_candidate text;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m5_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or expected_version < 0
     or expected_round_number is null
     or expected_round_number < 1
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m5_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := public.m5_receipt_fingerprint(
    'round.next', target_room_id, expected_version,
    expected_round_number, null
  );
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m5_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m5_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m5_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m5_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m5_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m5_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m5_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m5_failure('STALE_STATE');
  end if;
  if room_row.current_round_number <> expected_round_number then
    return public.m5_failure('CURRENT_ROUND_MISMATCH');
  end if;
  if room_row.state <> 'round_result' then
    return public.m5_failure('INVALID_STATE');
  end if;

  select * into round_row
  from public.rounds
  where room_id = room_row.id
    and round_number = room_row.current_round_number
  for update;
  if not found or round_row.status <> 'round_result' or not round_row.scores_frozen then
    return public.m5_failure('INVALID_STATE');
  end if;

  if round_row.round_number >= room_row.total_rounds then
    update public.rounds
    set version = round_row.version + 1,
        last_command_idempotency_key = p_idempotency_key,
        updated_at = now()
    where id = round_row.id;

    update public.rooms
    set state = 'final_result',
        current_reveal_index = null,
        updated_at = now(),
        last_meaningful_activity_at = now(),
        expires_at = now() + interval '24 hours',
        version = version + 1
    where id = room_row.id;
  else
    if room_row.pool_version <> 'abc-5-dasar-v1' then
      return public.m5_failure('NO_ELIGIBLE_LETTER');
    end if;

    select pool_letter
    into next_candidate
    from unnest(public.m3_pool_letters()) as available(pool_letter)
    where not (pool_letter = any(coalesce(room_row.accepted_letters, '{}'::text[])))
    order by random()
    limit 1;
    if next_candidate is null then
      return public.m5_failure('NO_ELIGIBLE_LETTER');
    end if;

    insert into public.rounds (
      id, room_id, round_number, status, candidate_letter,
      accepted_letter, rejected_letters, selection_cycle, version,
      last_command_idempotency_key, current_reveal_index, scores_frozen,
      category_scores, player_scores
    ) values (
      gen_random_uuid(), room_row.id, round_row.round_number + 1,
      'letter_selection', next_candidate, null, '{}'::text[], 0, 0,
      p_idempotency_key, null, false, '{}'::jsonb, '{}'::jsonb
    );

    update public.rooms
    set state = 'letter_selection',
        current_round_number = round_row.round_number + 1,
        current_reveal_index = null,
        updated_at = now(),
        last_meaningful_activity_at = now(),
        expires_at = now() + interval '24 hours',
        version = version + 1
    where id = room_row.id;
  end if;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M5 snapshot unavailable';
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
    actor_id, p_idempotency_key, 'round.next', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

revoke all on function public.round_reveal(uuid, bigint, integer, text)
  from public, anon;
revoke all on function public.reveal_next_category(uuid, bigint, integer, integer, text)
  from public, anon;
revoke all on function public.round_next(uuid, bigint, integer, text)
  from public, anon;
grant execute on function public.round_reveal(uuid, bigint, integer, text)
  to authenticated;
grant execute on function public.reveal_next_category(uuid, bigint, integer, integer, text)
  to authenticated;
grant execute on function public.round_next(uuid, bigint, integer, text)
  to authenticated;

commit;
