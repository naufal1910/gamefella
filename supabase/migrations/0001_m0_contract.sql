-- M0 acceptance fixture, not a deployment migration. Production commands must call
-- server-side transactions/RPCs; browsers never receive service credentials.

create type public.room_state as enum (
  'lobby', 'letter_selection', 'answering', 'reveal',
  'round_result', 'final_result', 'closed', 'expired'
);
create type public.round_state as enum ('letter_selection', 'answering', 'reveal', 'round_result');
create type public.submission_status as enum ('draft', 'submitted');
create type public.connection_status as enum ('online', 'reconnecting', 'offline');

create table public.rooms (
  id uuid primary key,
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  game_type text not null check (game_type = 'abc_five_basics'),
  state public.room_state not null default 'lobby',
  host_player_id uuid,
  total_rounds integer not null check (total_rounds between 1 and 10),
  current_round_number integer,
  current_reveal_index integer check (current_reveal_index is null or current_reveal_index >= 0),
  version bigint not null default 0 check (version >= 0),
  pool_version text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_meaningful_activity_at timestamptz not null default now(),
  expires_at timestamptz not null,
  expired_at timestamptz
);

create table public.players (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  auth_user_id uuid not null references auth.users(id),
  display_name text not null check (char_length(trim(display_name)) between 1 and 20),
  normalized_name text not null,
  joined_order integer not null check (joined_order >= 0),
  connection_status public.connection_status not null default 'online',
  total_score integer not null default 0 check (total_score >= 0),
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  grace_until timestamptz,
  unique (room_id, normalized_name),
  unique (room_id, auth_user_id),
  unique (room_id, joined_order)
);

alter table public.rooms
  add constraint rooms_host_player_fk
  foreign key (host_player_id) references public.players(id) deferrable initially deferred;

create table public.categories (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 30),
  normalized_name text not null,
  sort_order integer not null check (sort_order >= 0),
  unique (room_id, normalized_name),
  unique (room_id, sort_order)
);

create table public.rounds (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  round_number integer not null check (round_number between 1 and 10),
  status public.round_state not null,
  candidate_letter text not null check (candidate_letter ~ '^[A-PR-WY]$'),
  accepted_letter text check (accepted_letter is null or accepted_letter ~ '^[A-PR-WY]$'),
  rejected_letters text[] not null default '{}',
  current_reveal_index integer check (current_reveal_index is null or current_reveal_index >= 0),
  scores_frozen boolean not null default false,
  revealed_at timestamptz,
  completed_at timestamptz,
  category_scores jsonb not null default '{}'::jsonb,
  player_scores jsonb not null default '{}'::jsonb,
  unique (room_id, round_number)
);

create table public.submissions (
  id uuid primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  round_id uuid not null references public.rounds(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  status public.submission_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (round_id, player_id)
);

create table public.answers (
  id uuid primary key,
  submission_id uuid not null references public.submissions(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  raw_value text not null check (char_length(raw_value) <= 80),
  normalized_value text not null,
  score integer check (score is null or score in (0, 50, 100)),
  unique (submission_id, category_id)
);

-- Direct writes are intentionally absent. The command boundary/RPC performs all
-- authorization, expected-version checks, idempotency, and atomic score freezes.
alter table public.rooms enable row level security;
alter table public.players enable row level security;
alter table public.categories enable row level security;
alter table public.rounds enable row level security;
alter table public.submissions enable row level security;
alter table public.answers enable row level security;

create or replace function public.is_room_member(target_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.players
    where room_id = target_room_id and auth.uid() = auth_user_id
  );
$$;

-- These policies expose only metadata or the caller's own raw submission. The
-- sanitized snapshot RPC is the sole room-wide answer projection after reveal.
create policy rooms_member_read on public.rooms
  for select to authenticated using (public.is_room_member(id));
create policy players_self_read on public.players
  for select to authenticated using (auth.uid() = auth_user_id);
create policy categories_member_read on public.categories
  for select to authenticated using (public.is_room_member(room_id));
-- No direct round-row read policy: raw score maps and reveal indices are returned
-- only by the state-aware sanitized snapshot function.
create policy submissions_owner_read on public.submissions
  for select to authenticated using (
    exists (
      select 1 from public.players
      where players.id = submissions.player_id and players.auth_user_id = auth.uid()
    )
  );
create policy answers_owner_read on public.answers
  for select to authenticated using (
    exists (
      select 1
      from public.submissions
      join public.players on players.id = submissions.player_id
      where submissions.id = answers.submission_id and players.auth_user_id = auth.uid()
    )
  );

-- No INSERT/UPDATE/DELETE policies are granted to browser roles on these tables.
-- A SECURITY DEFINER snapshot function must filter to currentRevealIndex only,
-- and command functions must use a single database transaction.
