-- M1 deployment foundation. The database is authoritative; browser roles use the
-- server-side room_sync projection and cannot write foundation rows directly.

begin;

alter table public.players
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.categories
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.rounds
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();
alter table public.answers
  add column if not exists room_id uuid,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

update public.answers a
set room_id = s.room_id
from public.submissions s
where s.id = a.submission_id and a.room_id is null;

alter table public.answers
  alter column room_id set not null;

-- Composite keys make the room relationship explicit when a submission points
-- at both a room and a round/player. The single-column keys remain the public ids.
alter table public.players
  add constraint players_room_id_id_key unique (room_id, id);
alter table public.categories
  add constraint categories_room_id_id_key unique (room_id, id);
alter table public.rounds
  add constraint rounds_room_id_id_key unique (room_id, id);
alter table public.submissions
  add constraint submissions_room_id_id_key unique (room_id, id);
alter table public.rooms
  add constraint rooms_host_player_room_fk
    foreign key (id, host_player_id)
    references public.players (room_id, id)
    deferrable initially deferred;
alter table public.submissions
  add constraint submissions_round_room_fk
    foreign key (room_id, round_id)
    references public.rounds (room_id, id)
    on delete cascade,
  add constraint submissions_player_room_fk
    foreign key (room_id, player_id)
    references public.players (room_id, id)
    on delete cascade;
alter table public.answers
  add constraint answers_submission_room_fk
    foreign key (room_id, submission_id)
    references public.submissions (room_id, id)
    on delete cascade,
  add constraint answers_category_room_fk
    foreign key (room_id, category_id)
    references public.categories (room_id, id)
    on delete cascade;

create index if not exists rooms_state_expiry_idx
  on public.rooms (state, expires_at);
create index if not exists rooms_activity_idx
  on public.rooms (last_meaningful_activity_at desc);
create index if not exists players_room_join_order_idx
  on public.players (room_id, joined_order);
create index if not exists players_room_connection_idx
  on public.players (room_id, connection_status, last_seen_at);
create index if not exists categories_room_order_idx
  on public.categories (room_id, sort_order);
create index if not exists rounds_room_status_idx
  on public.rounds (room_id, status, round_number);
create index if not exists submissions_room_round_status_idx
  on public.submissions (room_id, round_id, status);
create index if not exists answers_category_idx
  on public.answers (category_id, submission_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger rooms_set_updated_at
before update on public.rooms
for each row execute function public.set_updated_at();
create trigger players_set_updated_at
before update on public.players
for each row execute function public.set_updated_at();
create trigger categories_set_updated_at
before update on public.categories
for each row execute function public.set_updated_at();
create trigger rounds_set_updated_at
before update on public.rounds
for each row execute function public.set_updated_at();
create trigger submissions_set_updated_at
before update on public.submissions
for each row execute function public.set_updated_at();
create trigger answers_set_updated_at
before update on public.answers
for each row execute function public.set_updated_at();

-- Keep the M0 policy names as the audit ledger, while revoking base-table
-- privileges so PostgREST cannot expose columns outside the snapshot contract.
revoke all on table
  public.rooms,
  public.players,
  public.categories,
  public.rounds,
  public.submissions,
  public.answers
from public, anon, authenticated;
revoke all on function public.is_room_member(uuid) from public, anon, authenticated;

create or replace function public.room_sync(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  room_row public.rooms%rowtype;
  round_row public.rounds%rowtype;
  category_row public.categories%rowtype;
  submission_row public.submissions%rowtype;
  actor_player_id uuid;
  room_header jsonb;
  players_json jsonb;
  categories_json jsonb;
  current_round_json jsonb;
  own_submission_json jsonb;
  groups_json jsonb;
  scores_json jsonb;
  round_scores_json jsonb;
  leaderboard_json jsonb;
begin
  if auth.uid() is null then
    return jsonb_build_object('kind', 'not_found');
  end if;

  select * into room_row
  from public.rooms
  where id = target_room_id;

  if not found then
    return jsonb_build_object('kind', 'not_found');
  end if;

  select p.id into actor_player_id
  from public.players p
  where p.room_id = room_row.id and p.auth_user_id = auth.uid();

  -- Missing membership deliberately looks identical to a missing room.
  if actor_player_id is null then
    return jsonb_build_object('kind', 'not_found');
  end if;

  if room_row.state not in ('expired', 'closed')
     and room_row.expires_at <= now() then
    update public.rooms
    set state = 'expired', expired_at = now(), updated_at = now(), version = version + 1
    where id = room_row.id and state not in ('expired', 'closed');
    select * into room_row from public.rooms where id = room_row.id;
  end if;

  room_header := jsonb_build_object(
    'id', room_row.id,
    'code', room_row.code,
    'state', room_row.state,
    'version', room_row.version,
    'totalRounds', room_row.total_rounds,
    'currentRoundNumber', room_row.current_round_number
  );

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

  if room_row.state in ('letter_selection', 'answering', 'reveal', 'round_result') then
    select * into round_row
    from public.rounds r
    where r.room_id = room_row.id
      and r.round_number = room_row.current_round_number;
    if not found then
      return jsonb_build_object('kind', 'not_found');
    end if;
  end if;

  if room_row.state = 'lobby' then
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'lobby',
        'players', players_json,
        'categories', categories_json
      )
    );
  end if;

  if room_row.state = 'letter_selection' then
    current_round_json := jsonb_build_object(
      'roundNumber', round_row.round_number,
      'candidateLetter', round_row.candidate_letter,
      'acceptedLetter', null
    );
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'letter_selection',
        'players', players_json,
        'categories', categories_json,
        'currentRound', current_round_json,
        'currentRevealIndex', null
      )
    );
  end if;

  if room_row.state = 'answering' then
    select jsonb_build_object(
      'status', s.status,
      'answers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'categoryId', a.category_id,
          'rawValue', a.raw_value,
          'normalizedValue', a.normalized_value
        ) order by c.sort_order)
        from public.answers a
        join public.categories c on c.id = a.category_id
        where a.submission_id = s.id
      ), '[]'::jsonb)
    ) into own_submission_json
    from public.submissions s
    where s.room_id = room_row.id
      and s.round_id = round_row.id
      and s.player_id = actor_player_id;

    if own_submission_json is null then
      return jsonb_build_object('kind', 'not_found');
    end if;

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
        end,
        'hasSubmitted', coalesce(s.status = 'submitted', false)
      ) order by p.joined_order
    ), '[]'::jsonb)
    into players_json
    from public.players p
    left join public.submissions s
      on s.player_id = p.id and s.round_id = round_row.id
    where p.room_id = room_row.id;

    current_round_json := jsonb_build_object(
      'roundNumber', round_row.round_number,
      'acceptedLetter', round_row.accepted_letter
    );
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'answering',
        'players', players_json,
        'categories', categories_json,
        'currentRound', current_round_json,
        'ownSubmission', own_submission_json,
        'currentRevealIndex', null
      )
    );
  end if;

  if room_row.state = 'reveal' then
    select * into category_row
    from public.categories c
    where c.room_id = room_row.id
    order by c.sort_order
    limit 1
    offset round_row.current_reveal_index;
    if not found then
      return jsonb_build_object('kind', 'not_found');
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'displayValue', grouped.display_value,
      'normalizedValue', grouped.normalized_value,
      'playerIds', grouped.player_ids,
      'count', grouped.answer_count,
      'score', case when grouped.answer_count > 1 then 100 else 50 end
    ) order by grouped.normalized_value collate "C"), '[]'::jsonb)
    into groups_json
    from (
      select
        min(a.raw_value collate "C") as display_value,
        a.normalized_value,
        jsonb_agg(s.player_id order by p.joined_order, p.id) as player_ids,
        count(*)::integer as answer_count
      from public.submissions s
      join public.players p on p.id = s.player_id
      join public.answers a on a.submission_id = s.id
      where s.room_id = room_row.id
        and s.round_id = round_row.id
        and s.status = 'submitted'
        and a.category_id = category_row.id
        and a.normalized_value <> ''
      group by a.normalized_value
    ) grouped;

    select coalesce(jsonb_agg(jsonb_build_object(
      'playerId', p.id,
      'score', coalesce((round_row.category_scores -> category_row.id::text ->> p.id::text)::integer, 0)
    ) order by p.joined_order), '[]'::jsonb)
    into scores_json
    from public.players p
    where p.room_id = room_row.id;

    current_round_json := jsonb_build_object(
      'roundNumber', round_row.round_number,
      'acceptedLetter', round_row.accepted_letter
    );
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'reveal',
        'players', players_json,
        'currentRound', current_round_json,
        'currentRevealIndex', round_row.current_reveal_index,
        'currentCategory', jsonb_build_object(
          'id', category_row.id,
          'name', category_row.name,
          'sortOrder', category_row.sort_order,
          'index', round_row.current_reveal_index
        ),
        'groups', groups_json,
        'categoryScores', scores_json
      )
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'playerId', p.id,
    'displayName', p.display_name,
    'score', coalesce((round_row.player_scores ->> p.id::text)::integer, 0)
  ) order by p.joined_order), '[]'::jsonb)
  into round_scores_json
  from public.players p
  where p.room_id = room_row.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'playerId', ordered.player_id,
    'displayName', ordered.display_name,
    'totalScore', ordered.total_score,
    'rank', ordered.rank,
    'tied', ordered.tied,
    'label', case
      when ordered.tied then 'Tied — ' || ordered.total_score::text
      else ordered.total_score::text
    end
  ) order by ordered.rank), '[]'::jsonb)
  into leaderboard_json
  from (
    select
      p.id as player_id,
      p.display_name,
      p.total_score,
      row_number() over (order by p.total_score desc, p.joined_order, p.id) as rank,
      count(*) over (partition by p.total_score) > 1 as tied
    from public.players p
    where p.room_id = room_row.id
  ) ordered;

  if room_row.state = 'round_result' then
    current_round_json := jsonb_build_object(
      'roundNumber', round_row.round_number,
      'acceptedLetter', round_row.accepted_letter
    );
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'round_result',
        'players', players_json,
        'currentRound', current_round_json,
        'roundScores', round_scores_json,
        'leaderboard', leaderboard_json,
        'currentRevealIndex', null
      )
    );
  end if;

  if room_row.state = 'final_result' then
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', 'final_result',
        'players', players_json,
        'leaderboard', leaderboard_json,
        'currentRevealIndex', null
      )
    );
  end if;

  if room_row.state in ('closed', 'expired') then
    return jsonb_build_object(
      'kind', 'snapshot',
      'snapshot', jsonb_build_object(
        'room', room_header,
        'state', room_row.state,
        'players', players_json,
        'currentRevealIndex', null
      )
    );
  end if;

  return jsonb_build_object('kind', 'not_found');
end;
$$;

revoke all on function public.room_sync(uuid) from public, anon;
grant execute on function public.room_sync(uuid) to authenticated;

commit;
