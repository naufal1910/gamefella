-- M2 room creation, joining, and lobby command boundary.
-- Browser roles still cannot write foundation tables directly. These small,
-- security-definer commands validate the authenticated actor and commit the
-- room aggregate in one PostgreSQL transaction.

begin;

create table public.room_command_receipts (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 1 and 128),
  command_type text not null check (command_type in ('room.create', 'room.join')),
  fingerprint text not null,
  room_id uuid references public.rooms(id) on delete set null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (auth_user_id, idempotency_key)
);

alter table public.room_command_receipts enable row level security;
revoke all on table public.room_command_receipts from public, anon, authenticated;

create or replace function public.normalize_room_text(value text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(regexp_replace(trim(value), '\s+', ' ', 'g'));
$$;

create or replace function public.m2_client_error(error_code text)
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
      when 'PLAYER_NAME_TAKEN' then 'That display name is already in use in this room.'
      when 'PLAYER_ALREADY_IN_ROOM' then 'This anonymous session is already in the room.'
      when 'INVALID_PLAYER_NAME' then 'Display name must be 1–20 characters.'
      when 'INVALID_CATEGORY' then 'Categories must be unique and 1–30 characters.'
      when 'INVALID_ROUND_COUNT' then 'Rounds must be between 1 and 10.'
      when 'MIN_PLAYERS_REQUIRED' then 'At least two players are required to start.'
      when 'INVALID_ROOM_CODE' then 'Room codes are six uppercase letters or numbers (excluding I, O, 0, and 1).'
      when 'IDEMPOTENCY_KEY_REUSED' then 'That retry key was already used for a different command.'
      when 'NOT_IMPLEMENTED' then 'Game start will be available in the next milestone.'
      else 'That command is invalid.'
    end,
    'retryable', error_code in ('STALE_STATE', 'SERVICE_UNAVAILABLE')
  );
end;
$$;

create or replace function public.m2_failure(error_code text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object('ok', false, 'error', public.m2_client_error(error_code));
$$;

create or replace function public.m2_lobby_snapshot(target_room_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  room_row public.rooms%rowtype;
  players_json jsonb;
  categories_json jsonb;
  player_count integer;
begin
  select * into room_row
  from public.rooms
  where id = target_room_id;

  if not found then
    return null;
  end if;

  select count(*)::integer into player_count
  from public.players
  where room_id = room_row.id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'displayName', p.display_name,
      'isHost', p.id = room_row.host_player_id,
      'joinedOrder', p.joined_order,
      'connectionStatus', case
        when p.connection_status = 'reconnecting'
          and p.grace_until is not null and p.grace_until <= now()
          then 'offline'
        else p.connection_status::text
      end
    ) order by p.joined_order
  ), '[]'::jsonb)
  into players_json
  from public.players p
  where p.room_id = room_row.id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'sortOrder', c.sort_order
    ) order by c.sort_order
  ), '[]'::jsonb)
  into categories_json
  from public.categories c
  where c.room_id = room_row.id;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', room_row.id,
      'code', room_row.code,
      'state', room_row.state,
      'version', room_row.version,
      'totalRounds', room_row.total_rounds,
      'currentRoundNumber', room_row.current_round_number
    ),
    'state', 'lobby',
    'players', players_json,
    'playerCount', player_count,
    'maxPlayers', 8,
    'categories', categories_json
  );
end;
$$;

revoke all on function public.normalize_room_text(text) from public, anon, authenticated;
revoke all on function public.m2_client_error(text) from public, anon, authenticated;
revoke all on function public.m2_failure(text) from public, anon, authenticated;
revoke all on function public.m2_lobby_snapshot(uuid) from public, anon, authenticated;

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
  room_id uuid;
  player_id uuid;
  room_code text;
  room_inserted boolean := false;
  code_attempt integer;
  category_value text;
  category_json jsonb;
  category_index integer;
  category_normalized text;
  normalized_names text[] := array[]::text[];
  display_name text;
  total_rounds integer;
  fingerprint text;
  existing_receipt public.room_command_receipts%rowtype;
  lobby jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m2_failure('UNAUTHENTICATED');
  end if;
  if p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m2_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  total_rounds := p_total_rounds;
  if total_rounds is null then
    return public.m2_failure('INVALID_ROUND_COUNT');
  end if;
  fingerprint := md5(jsonb_build_object(
    'type', 'room.create',
    'displayName', p_display_name,
    'totalRounds', total_rounds,
    'categories', p_categories
  )::text);

  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m2_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  display_name := trim(p_display_name);
  if p_display_name is null
     or char_length(display_name) < 1
     or char_length(display_name) > 20 then
    return public.m2_failure('INVALID_PLAYER_NAME');
  end if;
  if total_rounds < 1 or total_rounds > 10 then
    return public.m2_failure('INVALID_ROUND_COUNT');
  end if;
  if p_categories is null or jsonb_typeof(p_categories) <> 'array'
     or jsonb_array_length(p_categories) < 2
     or jsonb_array_length(p_categories) > 8 then
    return public.m2_failure('INVALID_CATEGORY');
  end if;

  for category_json, category_index in
    select value, ordinality::integer
    from jsonb_array_elements(p_categories) with ordinality as category_values(value, ordinality)
  loop
    if jsonb_typeof(category_json) <> 'string' then
      return public.m2_failure('INVALID_CATEGORY');
    end if;
    category_value := category_json #>> '{}';
    if category_value is null
       or char_length(trim(category_value)) < 1
       or char_length(trim(category_value)) > 30 then
      return public.m2_failure('INVALID_CATEGORY');
    end if;
    category_normalized := public.normalize_room_text(category_value);
    if category_normalized = any(normalized_names) then
      return public.m2_failure('INVALID_CATEGORY');
    end if;
    normalized_names := array_append(normalized_names, category_normalized);
  end loop;

  for code_attempt in 1..50 loop
    room_code := '';
    for category_index in 1..6 loop
      room_code := room_code || substr(
        'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
        floor(random() * 32)::integer + 1,
        1
      );
    end loop;
    room_id := gen_random_uuid();
    begin
      insert into public.rooms (
        id, code, game_type, state, total_rounds, pool_version,
        expires_at, last_meaningful_activity_at
      ) values (
        room_id, room_code, 'abc_five_basics', 'lobby', total_rounds,
        'abc-5-dasar-v1', now() + interval '24 hours', now()
      );
      room_inserted := true;
    exception when unique_violation then
      room_inserted := false;
    end;
    exit when room_inserted;
  end loop;

  if not room_inserted then
    return public.m2_failure('SERVICE_UNAVAILABLE');
  end if;

  for category_json, category_index in
    select value, ordinality::integer
    from jsonb_array_elements(p_categories) with ordinality as category_values(value, ordinality)
  loop
    category_value := category_json #>> '{}';
    insert into public.categories (
      id, room_id, name, normalized_name, sort_order
    ) values (
      gen_random_uuid(), room_id, trim(category_value),
      public.normalize_room_text(category_value), category_index - 1
    );
  end loop;

  player_id := gen_random_uuid();
  insert into public.players (
    id, room_id, auth_user_id, display_name, normalized_name, joined_order,
    connection_status, grace_until
  ) values (
    player_id, room_id, actor_id, display_name,
    public.normalize_room_text(display_name), 0, 'reconnecting',
    now() + interval '30 seconds'
  );
  update public.rooms
  set host_player_id = player_id
  where id = room_id;

  lobby := public.m2_lobby_snapshot(room_id);
  result := jsonb_build_object(
    'ok', true,
    'kind', 'snapshot',
    'replayed', false,
    'roomId', room_id,
    'actorPlayerId', player_id,
    'snapshot', lobby
  );
  insert into public.room_command_receipts (
    auth_user_id, idempotency_key, command_type, fingerprint, room_id, result
  ) values (
    actor_id, p_idempotency_key, 'room.create', fingerprint, room_id, result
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
  room_row public.rooms%rowtype;
  room_code text;
  display_name text;
  normalized_name_value text;
  player_id uuid;
  joined_order integer;
  fingerprint text;
  existing_receipt public.room_command_receipts%rowtype;
  lobby jsonb;
  result jsonb;
begin
  if actor_id is null then
    return public.m2_failure('UNAUTHENTICATED');
  end if;
  if p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m2_failure('INVALID_COMMAND');
  end if;

  perform pg_advisory_xact_lock(hashtext(actor_id::text || ':' || p_idempotency_key));
  fingerprint := md5(jsonb_build_object(
    'type', 'room.join',
    'roomCode', p_room_code,
    'displayName', p_display_name
  )::text);
  select * into existing_receipt
  from public.room_command_receipts
  where auth_user_id = actor_id and idempotency_key = p_idempotency_key;
  if found then
    if existing_receipt.fingerprint <> fingerprint then
      return public.m2_failure('IDEMPOTENCY_KEY_REUSED');
    end if;
    return jsonb_set(existing_receipt.result, '{replayed}', 'true'::jsonb, true);
  end if;

  if p_room_code is null then
    return public.m2_failure('INVALID_ROOM_CODE');
  end if;
  room_code := upper(trim(p_room_code));
  if room_code !~ '^[A-HJ-NP-Z2-9]{6}$' then
    return public.m2_failure('INVALID_ROOM_CODE');
  end if;
  display_name := trim(p_display_name);
  if p_display_name is null
     or char_length(display_name) < 1
     or char_length(display_name) > 20 then
    return public.m2_failure('INVALID_PLAYER_NAME');
  end if;
  normalized_name_value := public.normalize_room_text(display_name);

  select * into room_row
  from public.rooms
  where code = room_code
  for update;
  if not found then
    return public.m2_failure('ROOM_NOT_FOUND');
  end if;

  if room_row.state not in ('expired', 'closed')
     and room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m2_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'expired' then
    return public.m2_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m2_failure('ROOM_CLOSED');
  end if;
  if room_row.state <> 'lobby' then
    return public.m2_failure('GAME_ALREADY_STARTED');
  end if;
  if exists (
    select 1 from public.players
    where room_id = room_row.id and auth_user_id = actor_id
  ) then
    return public.m2_failure('PLAYER_ALREADY_IN_ROOM');
  end if;
  select count(*)::integer into joined_order
  from public.players
  where room_id = room_row.id;
  if joined_order >= 8 then
    return public.m2_failure('ROOM_FULL');
  end if;
  if exists (
    select 1 from public.players p
    where p.room_id = room_row.id and p.normalized_name = normalized_name_value
  ) then
    return public.m2_failure('PLAYER_NAME_TAKEN');
  end if;

  player_id := gen_random_uuid();
  begin
    insert into public.players (
      id, room_id, auth_user_id, display_name, normalized_name, joined_order,
      connection_status, grace_until
    ) values (
      player_id, room_row.id, actor_id, display_name, normalized_name_value,
      joined_order, 'reconnecting', now() + interval '30 seconds'
    );
  exception when unique_violation then
    if exists (
      select 1 from public.players
      where room_id = room_row.id and auth_user_id = actor_id
    ) then
      return public.m2_failure('PLAYER_ALREADY_IN_ROOM');
    end if;
    if exists (
      select 1 from public.players p
      where p.room_id = room_row.id
        and p.normalized_name = normalized_name_value
    ) then
      return public.m2_failure('PLAYER_NAME_TAKEN');
    end if;
    return public.m2_failure('SERVICE_UNAVAILABLE');
  end;

  update public.rooms
  set updated_at = now(), last_meaningful_activity_at = now(),
      expires_at = now() + interval '24 hours', version = version + 1
  where id = room_row.id;

  lobby := public.m2_lobby_snapshot(room_row.id);
  result := jsonb_build_object(
    'ok', true,
    'kind', 'snapshot',
    'replayed', false,
    'roomId', room_row.id,
    'actorPlayerId', player_id,
    'snapshot', lobby
  );
  insert into public.room_command_receipts (
    auth_user_id, idempotency_key, command_type, fingerprint, room_id, result
  ) values (
    actor_id, p_idempotency_key, 'room.join', fingerprint, room_row.id, result
  );
  return result;
end;
$$;

-- Keep the M1 sync implementation authoritative while adding the M2 lobby
-- count fields at the provider boundary. The wrapper does not add identity or
-- answer data; it only derives count from the already-sanitized player list.
alter function public.room_sync(uuid) rename to room_sync_foundation;
revoke all on function public.room_sync_foundation(uuid) from public, anon, authenticated;

create or replace function public.room_sync(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
  snapshot jsonb;
begin
  result := public.room_sync_foundation(target_room_id);
  if result ->> 'kind' = 'snapshot'
     and result -> 'snapshot' ->> 'state' = 'lobby' then
    snapshot := result -> 'snapshot';
    snapshot := jsonb_set(
      snapshot,
      '{playerCount}',
      to_jsonb(jsonb_array_length(coalesce(snapshot -> 'players', '[]'::jsonb))),
      true
    );
    snapshot := jsonb_set(snapshot, '{maxPlayers}', '8'::jsonb, true);
    return jsonb_set(result, '{snapshot}', snapshot, true);
  end if;
  return result;
end;
$$;

-- M2 deliberately exposes a typed start-command seam only. M3 owns the
-- letter-selection transition; this function enforces host/min-player guards
-- and leaves a valid lobby unchanged.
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
  player_count integer;
begin
  if actor_id is null then
    return public.m2_failure('UNAUTHENTICATED');
  end if;
  if target_room_id is null
     or expected_version is null
     or p_idempotency_key is null
     or char_length(trim(p_idempotency_key)) = 0
     or char_length(p_idempotency_key) > 128 then
    return public.m2_failure('INVALID_COMMAND');
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id
  for update;
  if not found then
    return public.m2_failure('ROOM_NOT_FOUND');
  end if;
  if room_row.state = 'expired' then
    return public.m2_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m2_failure('ROOM_CLOSED');
  end if;
  if room_row.state not in ('expired', 'closed')
     and room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    return public.m2_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'expired' then
    return public.m2_failure('ROOM_EXPIRED');
  end if;
  if room_row.state = 'closed' then
    return public.m2_failure('ROOM_CLOSED');
  end if;
  select * into actor_player
  from public.players
  where room_id = room_row.id and auth_user_id = actor_id;
  if not found then
    return public.m2_failure('NOT_ROOM_MEMBER');
  end if;
  if actor_player.id <> room_row.host_player_id then
    return public.m2_failure('NOT_HOST');
  end if;
  if room_row.version <> expected_version then
    return public.m2_failure('STALE_STATE');
  end if;
  if room_row.state <> 'lobby' or room_row.current_round_number is not null then
    return public.m2_failure('INVALID_STATE');
  end if;
  select count(*)::integer into player_count
  from public.players where room_id = room_row.id;
  if player_count < 2 then
    return public.m2_failure('MIN_PLAYERS_REQUIRED');
  end if;
  return public.m2_failure('NOT_IMPLEMENTED');
end;
$$;

create or replace function public.room_set_connection_status(
  target_room_id uuid,
  next_status public.connection_status
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or target_room_id is null or next_status is null then
    return false;
  end if;

  update public.players
  set connection_status = next_status,
      last_seen_at = now(),
      grace_until = case
        when next_status = 'online' then null
        else now() + interval '30 seconds'
      end
  where room_id = target_room_id and auth_user_id = auth.uid();
  return found;
end;
$$;

create or replace function public.room_reconcile_departures(
  target_room_id uuid,
  departed_player_ids uuid[]
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if target_room_id is null or departed_player_ids is null then
    return false;
  end if;
  update public.players
  set connection_status = 'reconnecting',
      last_seen_at = now(),
      grace_until = now() + interval '30 seconds'
  where room_id = target_room_id
    and connection_status = 'online'
    and id = any(departed_player_ids);
  return true;
end;
$$;

create policy "room members receive lobby realtime"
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

create policy "room members publish bound lobby realtime"
on realtime.messages
for insert
to authenticated
with check (
  extension in ('broadcast', 'presence')
  and exists (
    select 1 from public.players
    where auth_user_id = auth.uid()
      and room_id::text = substring(realtime.topic() from 6)
      and (
        extension = 'broadcast'
        or payload ->> 'playerId' = id::text
      )
  )
);

revoke all on function public.room_sync(uuid) from public, anon;
revoke all on function public.room_sync_foundation(uuid) from public, anon, authenticated;
revoke all on function public.room_create(text, integer, jsonb, text) from public, anon;
revoke all on function public.room_join(text, text, text) from public, anon;
revoke all on function public.room_start(uuid, bigint, text) from public, anon;
revoke all on function public.room_set_connection_status(uuid, public.connection_status) from public, anon;
revoke all on function public.room_reconcile_departures(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.room_sync(uuid) to authenticated;
grant execute on function public.room_create(text, integer, jsonb, text) to authenticated;
grant execute on function public.room_join(text, text, text) to authenticated;
grant execute on function public.room_start(uuid, bigint, text) to authenticated;
grant execute on function public.room_set_connection_status(uuid, public.connection_status) to authenticated;
grant execute on function public.room_reconcile_departures(uuid, uuid[]) to service_role;

commit;
