-- M6 realtime resilience, reconnect, rate limiting, and temporary-room cleanup.
-- Broadcast and Presence remain hints. This migration adds no realtime state;
-- every browser restoration still reads the sanitized room_sync projection.

begin;

alter table public.room_command_receipts
  drop constraint if exists room_command_receipts_command_type_check;
alter table public.room_command_receipts
  add constraint room_command_receipts_command_type_check
  check (command_type in (
    'room.create', 'room.join', 'game.start',
    'letter.reshuffle', 'letter.accept',
    'answer.update_draft', 'answer.submit',
    'round.reveal', 'reveal.next_category', 'round.next',
    'session.reconnect'
  ));

create or replace function public.m6_client_error(error_code text)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  delegated jsonb;
begin
  if error_code = 'RATE_LIMITED' then
    return jsonb_build_object(
      'code', 'RATE_LIMITED',
      'message', 'Too many requests. Try again shortly.',
      'retryable', true
    );
  end if;
  if error_code = 'SESSION_LOST' then
    return jsonb_build_object(
      'code', 'SESSION_LOST',
      'message', 'Your anonymous session was lost. Create or join a room again.',
      'retryable', false
    );
  end if;
  delegated := public.m5_failure(error_code) -> 'error';
  return coalesce(
    delegated,
    jsonb_build_object(
      'code', 'SERVICE_UNAVAILABLE',
      'message', 'The game service is temporarily unavailable. Try again.',
      'retryable', true
    )
  );
end;
$$;

create or replace function public.m6_failure(error_code text)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('ok', false, 'error', public.m6_client_error(error_code));
$$;

revoke all on function public.m6_client_error(text) from public, anon, authenticated;
revoke all on function public.m6_failure(text) from public, anon, authenticated;

-- A bounded actor/window bucket is enough for the MVP. It is not game state,
-- is never returned to a browser, and is reset atomically after one minute.
create table if not exists public.room_rate_limit_buckets (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  bucket text not null check (bucket in ('room.create', 'room.join', 'game')),
  window_started_at timestamptz not null,
  attempt_count integer not null check (attempt_count >= 0),
  primary key (auth_user_id, bucket)
);

alter table public.room_rate_limit_buckets enable row level security;
revoke all on table public.room_rate_limit_buckets from public, anon, authenticated;
create index if not exists room_rate_limit_window_idx
  on public.room_rate_limit_buckets (window_started_at);

create table public.room_connection_contexts (
  room_id uuid not null references public.rooms(id) on delete cascade,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  context_id text not null check (char_length(context_id) between 1 and 128),
  connection_status public.connection_status not null,
  refreshed_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '90 seconds'),
  primary key (room_id, auth_user_id, context_id)
);

alter table public.room_connection_contexts enable row level security;
revoke all on table public.room_connection_contexts from public, anon, authenticated;

create or replace function public.m6_has_receipt(
  actor_id uuid,
  p_idempotency_key text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if actor_id is null or p_idempotency_key is null then
    return false;
  end if;
  -- Serialize the receipt check with the underlying command's actor/key lock.
  -- A concurrent retry therefore waits for the first transaction and replays
  -- its receipt instead of consuming a rate-limit slot.
  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  return exists (
    select 1
    from public.room_command_receipts
    where auth_user_id = actor_id
      and idempotency_key = p_idempotency_key
  );
end;
$$;

create or replace function public.m6_take_rate_limit(
  actor_id uuid,
  bucket_name text,
  max_attempts integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  bucket_row public.room_rate_limit_buckets%rowtype;
  window_start timestamptz := now();
begin
  if actor_id is null or bucket_name not in ('room.create', 'room.join', 'game')
     or max_attempts is null or max_attempts < 1 then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || bucket_name));
  select * into bucket_row
  from public.room_rate_limit_buckets
  where auth_user_id = actor_id and bucket = bucket_name
  for update;

  if not found or bucket_row.window_started_at <= now() - interval '1 minute' then
    insert into public.room_rate_limit_buckets (
      auth_user_id, bucket, window_started_at, attempt_count
    ) values (actor_id, bucket_name, window_start, 1)
    on conflict (auth_user_id, bucket) do update
      set window_started_at = excluded.window_started_at,
          attempt_count = 1;
    return true;
  end if;

  if bucket_row.attempt_count >= max_attempts then
    return false;
  end if;

  update public.room_rate_limit_buckets
  set attempt_count = attempt_count + 1
  where auth_user_id = actor_id and bucket = bucket_name;
  return true;
end;
$$;

create or replace function public.room_recover_command(
  p_idempotency_key text,
  p_command_type text
)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select receipt.result
  from public.room_command_receipts receipt
  where receipt.auth_user_id = auth.uid()
    and receipt.idempotency_key = p_idempotency_key
    and receipt.command_type = p_command_type
    and p_command_type in ('room.create', 'room.join');
$$;

create or replace function public.m6_release_rate_limit(
  actor_id uuid,
  bucket_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if actor_id is null or bucket_name not in ('room.create', 'room.join', 'game') then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || bucket_name));
  update public.room_rate_limit_buckets
  set attempt_count = greatest(0, attempt_count - 1)
  where auth_user_id = actor_id
    and bucket = bucket_name
    and window_started_at > now() - interval '1 minute';
end;
$$;

revoke all on function public.m6_has_receipt(uuid, text) from public, anon, authenticated;
revoke all on function public.m6_take_rate_limit(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.m6_release_rate_limit(uuid, text)
  from public, anon, authenticated;

-- Keep the existing M0-M5 implementations intact behind private names. The
-- public wrappers charge a bucket only after checking the durable receipt, so a
-- timeout/retry with the same actor/key remains a replay rather than a denial.
alter function public.room_sync(uuid) rename to m6_room_sync_base;
alter function public.room_create(text, integer, jsonb, text)
  rename to m6_room_create_unlimited;
alter function public.room_join(text, text, text)
  rename to m6_room_join_unlimited;
alter function public.room_start(uuid, bigint, text)
  rename to m6_room_start_unlimited;
alter function public.letter_reshuffle(uuid, bigint, text, text, integer)
  rename to m6_letter_reshuffle_unlimited;
alter function public.letter_accept(uuid, bigint, text, text, integer)
  rename to m6_letter_accept_unlimited;
alter function public.answer_update_draft(uuid, bigint, integer, jsonb, text)
  rename to m6_answer_update_draft_unlimited;
alter function public.answer_submit(uuid, bigint, integer, text)
  rename to m6_answer_submit_unlimited;
alter function public.round_reveal(uuid, bigint, integer, text)
  rename to m6_round_reveal_unlimited;
alter function public.reveal_next_category(uuid, bigint, integer, integer, text)
  rename to m6_reveal_next_category_unlimited;
alter function public.round_next(uuid, bigint, integer, text)
  rename to m6_round_next_unlimited;

revoke all on function public.m6_room_sync_base(uuid)
  from public, anon, authenticated;
revoke all on function public.m6_room_create_unlimited(text, integer, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.m6_room_join_unlimited(text, text, text)
  from public, anon, authenticated;
revoke all on function public.m6_room_start_unlimited(uuid, bigint, text)
  from public, anon, authenticated;
revoke all on function public.m6_letter_reshuffle_unlimited(uuid, bigint, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.m6_letter_accept_unlimited(uuid, bigint, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.m6_answer_update_draft_unlimited(uuid, bigint, integer, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.m6_answer_submit_unlimited(uuid, bigint, integer, text)
  from public, anon, authenticated;
revoke all on function public.m6_round_reveal_unlimited(uuid, bigint, integer, text)
  from public, anon, authenticated;
revoke all on function public.m6_reveal_next_category_unlimited(uuid, bigint, integer, integer, text)
  from public, anon, authenticated;
revoke all on function public.m6_round_next_unlimited(uuid, bigint, integer, text)
  from public, anon, authenticated;

-- The caller's own player id is safe membership metadata. It lets a refreshed
-- browser recover its identity without trusting a stored player id.
create or replace function public.room_sync(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
  actor_player_id uuid;
begin
  result := public.m6_room_sync_base(target_room_id);
  if result ->> 'kind' <> 'snapshot' then
    return result;
  end if;
  select p.id into actor_player_id
  from public.players p
  where p.room_id = target_room_id and p.auth_user_id = auth.uid();
  if actor_player_id is null then
    return jsonb_build_object('kind', 'not_found');
  end if;
  return jsonb_set(result, '{actorPlayerId}', to_jsonb(actor_player_id), true);
end;
$$;

create or replace function public.room_create(
  p_display_name text,
  p_total_rounds integer default 3,
  p_categories jsonb default '["Buah", "Hewan", "Negara"]'::jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_id uuid := auth.uid();
  result jsonb;
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_room_create_unlimited(
      p_display_name, p_total_rounds, p_categories, p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'room.create', 3
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  result := public.m6_room_create_unlimited(
    p_display_name, p_total_rounds, p_categories, p_idempotency_key
  );
  return result;
end;
$$;

create or replace function public.room_join(
  p_room_code text,
  p_display_name text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_id uuid := auth.uid();
  result jsonb;
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_room_join_unlimited(
      p_room_code, p_display_name, p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'room.join', 10
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  result := public.m6_room_join_unlimited(
    p_room_code, p_display_name, p_idempotency_key
  );
  if result ->> 'ok' = 'true' then
    perform public.m6_release_rate_limit(actor_id, 'room.join');
  end if;
  return result;
end;
$$;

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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_room_start_unlimited(
      target_room_id, expected_version, p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_room_start_unlimited(
    target_room_id, expected_version, p_idempotency_key
  );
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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_letter_reshuffle_unlimited(
      target_room_id, expected_version, expected_candidate_letter,
      p_idempotency_key, expected_round_number
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_letter_reshuffle_unlimited(
    target_room_id, expected_version, expected_candidate_letter,
    p_idempotency_key, expected_round_number
  );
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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_letter_accept_unlimited(
      target_room_id, expected_version, expected_candidate_letter,
      p_idempotency_key, expected_round_number
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_letter_accept_unlimited(
    target_room_id, expected_version, expected_candidate_letter,
    p_idempotency_key, expected_round_number
  );
end;
$$;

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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_answer_update_draft_unlimited(
      target_room_id, expected_version, expected_round_number,
      p_answers, p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_answer_update_draft_unlimited(
    target_room_id, expected_version, expected_round_number,
    p_answers, p_idempotency_key
  );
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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_answer_submit_unlimited(
      target_room_id, expected_version, expected_round_number,
      p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_answer_submit_unlimited(
    target_room_id, expected_version, expected_round_number,
    p_idempotency_key
  );
end;
$$;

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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_round_reveal_unlimited(
      target_room_id, expected_version, expected_round_number,
      p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_round_reveal_unlimited(
    target_room_id, expected_version, expected_round_number,
    p_idempotency_key
  );
end;
$$;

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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_reveal_next_category_unlimited(
      target_room_id, expected_version, expected_round_number,
      expected_reveal_index, p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_reveal_next_category_unlimited(
    target_room_id, expected_version, expected_round_number,
    expected_reveal_index, p_idempotency_key
  );
end;
$$;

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
begin
  if public.m6_has_receipt(actor_id, p_idempotency_key) then
    return public.m6_round_next_unlimited(
      target_room_id, expected_version, expected_round_number,
      p_idempotency_key
    );
  end if;
  if actor_id is not null and not public.m6_take_rate_limit(
    actor_id, 'game', 120
  ) then
    return public.m6_failure('RATE_LIMITED');
  end if;
  return public.m6_round_next_unlimited(
    target_room_id, expected_version, expected_round_number,
    p_idempotency_key
  );
end;
$$;

-- Reconnect is a presence/session signal only: membership, host relation,
-- scores, submissions, and room version are not changed. The receipt makes a
-- timeout retry return the same sanitized snapshot.
create or replace function public.room_reconnect(
  target_room_id uuid,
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
  existing_receipt public.room_command_receipts%rowtype;
  fingerprint text;
  sync_result jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m6_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m6_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := md5(jsonb_build_object(
    'type', 'session.reconnect', 'roomId', target_room_id
  )::text);
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m6_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m6_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m6_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m6_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m6_failure('ROOM_EXPIRED');
  end if;

  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id
  for update;
  if not found then
    return public.m6_failure('SESSION_LOST');
  end if;

  delete from public.room_connection_contexts
  where room_id = room_row.id
    and auth_user_id = actor_id
    and expires_at <= now();
  update public.players
  set connection_status = case
        when exists (
          select 1 from public.room_connection_contexts context
          where context.room_id = room_row.id
            and context.auth_user_id = actor_id
            and context.expires_at > now()
            and context.connection_status = 'online'
        ) then 'online'::public.connection_status
        when exists (
          select 1 from public.room_connection_contexts context
          where context.room_id = room_row.id
            and context.auth_user_id = actor_id
            and context.expires_at > now()
        ) then 'reconnecting'::public.connection_status
        else 'offline'::public.connection_status
      end,
      last_seen_at = now(),
      grace_until = case
        when exists (
          select 1 from public.room_connection_contexts context
          where context.room_id = room_row.id
            and context.auth_user_id = actor_id
            and context.expires_at > now()
            and context.connection_status = 'online'
        ) then null
        when exists (
          select 1 from public.room_connection_contexts context
          where context.room_id = room_row.id
            and context.auth_user_id = actor_id
            and context.expires_at > now()
        ) then now() + interval '5 minutes'
        else null
      end
  where id = actor_player.id;

  sync_result := public.room_sync(room_row.id);
  if sync_result ->> 'kind' <> 'snapshot' then
    raise exception using message = 'M6 reconnect snapshot unavailable';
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
    actor_id, p_idempotency_key, 'session.reconnect', fingerprint,
    room_row.id, result
  );
  return result;
end;
$$;

-- Connection updates are authenticated self-signals. They never remove a
-- member, change host, increment the room version, or touch game data.
drop function public.room_set_connection_status(uuid, public.connection_status);
create or replace function public.room_set_connection_status(
  target_room_id uuid,
  next_status public.connection_status
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  room_row public.rooms%rowtype;
begin
  if auth.uid() is null or target_room_id is null or next_status is null then
    return public.m6_failure('INVALID_COMMAND');
  end if;
  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m6_failure('NOT_ROOM_MEMBER');
  end if;
  if room_row.state = 'expired' then
    return public.m6_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m6_failure('ROOM_CLOSED');
  end if;
  if room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m6_failure('ROOM_EXPIRED');
  end if;
  update public.players
  set connection_status = next_status,
      last_seen_at = now(),
      grace_until = case
        when next_status = 'online' then null
        when next_status = 'reconnecting' then now() + interval '5 minutes'
        else null
      end
  where room_id = target_room_id and auth_user_id = auth.uid();
  if not found then
    return public.m6_failure('NOT_ROOM_MEMBER');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.room_set_connection_context(
  target_room_id uuid,
  target_context_id text,
  context_active boolean,
  next_status public.connection_status
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  room_row public.rooms%rowtype;
  active_contexts integer;
begin
  if auth.uid() is null or target_room_id is null
     or target_context_id is null
     or char_length(target_context_id) not between 1 and 128
     or context_active is null or next_status is null then
    return public.m6_failure('INVALID_COMMAND');
  end if;
  perform pg_advisory_xact_lock(
    hashtext(target_room_id::text || ':' || auth.uid()::text)
  );
  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m6_failure('NOT_ROOM_MEMBER');
  end if;
  if room_row.state = 'expired' or room_row.expires_at <= now() then
    if room_row.state <> 'expired' then
      update public.rooms
      set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
      where id = room_row.id and state not in ('expired', 'closed');
    end if;
    return public.m6_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m6_failure('ROOM_CLOSED');
  end if;
  if not exists (
    select 1 from public.players
    where room_id = target_room_id and auth_user_id = auth.uid()
  ) then
    return public.m6_failure('NOT_ROOM_MEMBER');
  end if;
  delete from public.room_connection_contexts
  where room_id = target_room_id
    and auth_user_id = auth.uid()
    and expires_at <= now();
  if context_active then
    if not exists (
      select 1 from public.room_connection_contexts
      where room_id = target_room_id
        and auth_user_id = auth.uid()
        and context_id = target_context_id
    ) and (
      select count(*) from public.room_connection_contexts
      where room_id = target_room_id and auth_user_id = auth.uid()
    ) >= 16 then
      return public.m6_failure('RATE_LIMITED');
    end if;
    insert into public.room_connection_contexts (
      room_id, auth_user_id, context_id, connection_status, refreshed_at, expires_at
    ) values (
      target_room_id, auth.uid(), target_context_id, next_status, now(),
      now() + interval '90 seconds'
    )
    on conflict (room_id, auth_user_id, context_id)
    do update set connection_status = excluded.connection_status,
      refreshed_at = excluded.refreshed_at,
      expires_at = excluded.expires_at;
  else
    delete from public.room_connection_contexts
    where room_id = target_room_id
      and auth_user_id = auth.uid()
      and context_id = target_context_id;
  end if;
  select count(*)::integer into active_contexts
  from public.room_connection_contexts
  where room_id = target_room_id
    and auth_user_id = auth.uid()
    and expires_at > now();
  update public.players
  set connection_status = case
        when exists (
          select 1 from public.room_connection_contexts
          where room_id = target_room_id and auth_user_id = auth.uid()
            and expires_at > now() and connection_status = 'online'
        ) then 'online'::public.connection_status
        when active_contexts > 0 then 'reconnecting'::public.connection_status
        else 'offline'::public.connection_status
      end,
      last_seen_at = now(),
      grace_until = case
        when exists (
          select 1 from public.room_connection_contexts
          where room_id = target_room_id and auth_user_id = auth.uid()
            and expires_at > now() and connection_status = 'online'
        ) then null
        when active_contexts > 0 then now() + interval '5 minutes'
        else null
      end
  where room_id = target_room_id and auth_user_id = auth.uid();
  return jsonb_build_object('ok', true, 'activeContexts', active_contexts);
end;
$$;

create or replace function public.cleanup_connection_contexts(
  batch_size integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  bounded_batch integer := least(greatest(coalesce(batch_size, 100), 1), 1000);
  cleaned integer;
begin
  with due as (
    select room_id, auth_user_id, context_id
    from public.room_connection_contexts
    where expires_at <= now()
    order by expires_at, room_id, auth_user_id, context_id
    limit bounded_batch
    for update skip locked
  ), removed as (
    delete from public.room_connection_contexts context
    using due
    where context.room_id = due.room_id
      and context.auth_user_id = due.auth_user_id
      and context.context_id = due.context_id
    returning context.room_id, context.auth_user_id
  ), affected as (
    select distinct room_id, auth_user_id from removed
  ), updated as (
    update public.players player
    set connection_status = case
          when exists (
            select 1 from public.room_connection_contexts context
            where context.room_id = player.room_id
              and context.auth_user_id = player.auth_user_id
              and context.expires_at > now()
              and context.connection_status = 'online'
          ) then 'online'::public.connection_status
          when exists (
            select 1 from public.room_connection_contexts context
            where context.room_id = player.room_id
              and context.auth_user_id = player.auth_user_id
              and context.expires_at > now()
          ) then 'reconnecting'::public.connection_status
          else 'offline'::public.connection_status
        end,
        grace_until = case when exists (
          select 1 from public.room_connection_contexts context
          where context.room_id = player.room_id
            and context.auth_user_id = player.auth_user_id
            and context.expires_at > now()
        ) then now() + interval '5 minutes' else null end
    from affected
    where player.room_id = affected.room_id
      and player.auth_user_id = affected.auth_user_id
    returning player.id
  )
  select count(*)::integer into cleaned from updated;
  return jsonb_build_object('cleanedPlayers', cleaned);
end;
$$;

-- Bounded, repeatable cleanup path. Rooms are marked first and deleted only
-- after the one-hour safety buffer; closed/active rooms are never selected.
create or replace function public.cleanup_expired_rooms(batch_size integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  bounded_batch integer := least(greatest(coalesce(batch_size, 100), 1), 1000);
  marked_ids uuid[];
  deleted_ids uuid[];
begin
  with due as (
    select id
    from public.rooms
    where state not in ('expired', 'closed')
      and expires_at <= now()
    order by expires_at, id
    limit bounded_batch
  ), marked as (
    update public.rooms r
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    from due
    where r.id = due.id
    returning r.id
  )
  select coalesce(array_agg(id order by id), '{}'::uuid[])
  into marked_ids
  from marked;

  with due as (
    select id
    from public.rooms
    where state = 'expired'
      and expired_at is not null
      and expired_at <= now() - interval '1 hour'
    order by expired_at, id
    limit bounded_batch
  ), deleted as (
    delete from public.rooms r
    using due
    where r.id = due.id
    returning r.id
  )
  select coalesce(array_agg(id order by id), '{}'::uuid[])
  into deleted_ids
  from deleted;

  return jsonb_build_object(
    'markedExpiredRoomIds', to_jsonb(marked_ids),
    'deletedRoomIds', to_jsonb(deleted_ids)
  );
end;
$$;

revoke all on function public.room_sync(uuid) from public, anon;
revoke all on function public.room_create(text, integer, jsonb, text) from public, anon;
revoke all on function public.room_join(text, text, text) from public, anon;
revoke all on function public.room_start(uuid, bigint, text) from public, anon;
revoke all on function public.letter_reshuffle(uuid, bigint, text, text, integer)
  from public, anon;
revoke all on function public.letter_accept(uuid, bigint, text, text, integer)
  from public, anon;
revoke all on function public.answer_update_draft(uuid, bigint, integer, jsonb, text)
  from public, anon;
revoke all on function public.answer_submit(uuid, bigint, integer, text)
  from public, anon;
revoke all on function public.round_reveal(uuid, bigint, integer, text)
  from public, anon;
revoke all on function public.reveal_next_category(uuid, bigint, integer, integer, text)
  from public, anon;
revoke all on function public.round_next(uuid, bigint, integer, text)
  from public, anon;
revoke all on function public.room_reconnect(uuid, text)
  from public, anon, authenticated;
revoke all on function public.room_recover_command(text, text)
  from public, anon;
revoke all on function public.room_set_connection_status(uuid, public.connection_status)
  from public, anon;
revoke all on function public.room_set_connection_context(uuid, text, boolean, public.connection_status)
  from public, anon;
revoke all on function public.cleanup_connection_contexts(integer)
  from public, anon, authenticated;
revoke all on function public.cleanup_expired_rooms(integer)
  from public, anon, authenticated;

grant execute on function public.room_sync(uuid) to authenticated;
grant execute on function public.room_create(text, integer, jsonb, text) to authenticated;
grant execute on function public.room_join(text, text, text) to authenticated;
grant execute on function public.room_start(uuid, bigint, text) to authenticated;
grant execute on function public.letter_reshuffle(uuid, bigint, text, text, integer)
  to authenticated;
grant execute on function public.letter_accept(uuid, bigint, text, text, integer)
  to authenticated;
grant execute on function public.answer_update_draft(uuid, bigint, integer, jsonb, text)
  to authenticated;
grant execute on function public.answer_submit(uuid, bigint, integer, text)
  to authenticated;
grant execute on function public.round_reveal(uuid, bigint, integer, text)
  to authenticated;
grant execute on function public.reveal_next_category(uuid, bigint, integer, integer, text)
  to authenticated;
grant execute on function public.round_next(uuid, bigint, integer, text)
  to authenticated;
grant execute on function public.room_reconnect(uuid, text)
  to authenticated;
grant execute on function public.room_recover_command(text, text)
  to authenticated;
grant execute on function public.room_set_connection_status(uuid, public.connection_status)
  to authenticated;
grant execute on function public.room_set_connection_context(uuid, text, boolean, public.connection_status)
  to authenticated;

-- A member may publish only an empty invalidation or its numeric room version;
-- Presence may carry only its own player marker and optional connection status.
drop policy if exists "room members receive lobby realtime" on realtime.messages;
drop policy if exists "room members publish bound lobby realtime" on realtime.messages;

create policy "room members receive m6 realtime hints"
on realtime.messages
for select
to authenticated
using (
  extension in ('broadcast', 'presence')
  and exists (
    select 1 from public.players
    where auth_user_id = auth.uid()
      and room_id::text = substring(realtime.topic() from 6)
  )
);

create policy "room members publish m6 realtime hints"
on realtime.messages
for insert
to authenticated
with check (
  exists (
    select 1 from public.players p
    where p.auth_user_id = auth.uid()
      and p.room_id::text = substring(realtime.topic() from 6)
      and (
        (
          extension = 'broadcast'
          and (
            payload = '{}'::jsonb
            or (
              (select count(*) from jsonb_object_keys(payload)) = 1
              and payload ? 'version'
              and (payload ->> 'version') ~ '^[0-9]+$'
            )
          )
        )
        or (
          extension = 'presence'
          and (
            payload = jsonb_build_object('playerId', p.id::text)
            or (
              (select count(*) from jsonb_object_keys(payload)) = 2
              and payload ->> 'playerId' = p.id::text
              and payload ->> 'status' in ('online', 'reconnecting', 'offline')
            )
          )
        )
      )
  )
);

commit;
