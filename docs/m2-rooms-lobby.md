# M2 rooms and lobby

M2 adds the accessible launcher create/join flow and the Supabase room command
boundary. The authoritative provider implementation is
`supabase/migrations/0003_m2_rooms_lobby.sql`; the typed server adapters are in
`src/features/room/commands.ts` and the HTTP routes are under `app/api/room`.

## Command boundary

`room_create` and `room_join` are `SECURITY DEFINER` RPCs granted only to the
authenticated role. They derive the actor from `auth.uid()`, validate all
untrusted names/categories/codes, lock the room where membership is changing,
and return a sanitized lobby snapshot. Browser roles retain no direct table
write privileges. The create transaction inserts the room, ordered categories,
creator membership, and deferred host relationship together.

Create defaults are 3 rounds and `Buah`, `Hewan`, `Negara`; rounds are 1–10,
categories are 2–8, category names are unique after trim/lowercase/repeated-space
normalization, and player names are 1–20 trimmed characters. Room codes are
server-generated six-character uppercase handles from the ambiguity-reduced
alphabet and are normalized to uppercase for lookup. Membership is unique by
room/anonymous identity and normalized name, and the room lock enforces the
8-player cap so the eighth join succeeds and the ninth is rejected.

Successful create/join commands retain an actor+idempotency-key receipt in
`room_command_receipts`; retries replay the sanitized result and a changed
payload returns `IDEMPOTENCY_KEY_REUSED`. Receipts survive room deletion via the
nullable room relationship. `room_start` is an authorization/minimum-player
seam for M2: it checks membership, host, lobby state, version, and two-player
minimum, then returns `NOT_IMPLEMENTED` without leaving the lobby. Letter/state
transitions were subsequently implemented by M3; see
[`m3-rounds-letter-selection.md`](m3-rounds-letter-selection.md) for the current
`room_start` contract.

Lobby snapshots expose only room header/configuration, ordered category
summaries, player display summaries, explicit player count/capacity, host text
marker, and connection status. Authenticated members persist their own
connection status through `/api/room/status`; Presence remains a transport
signal and Broadcast remains an invalidation signal, never authoritative room
state. Refresh restores the anonymous session for a stored room, while refresh
and realtime invalidation use `/api/room/sync` to read the authoritative
PostgreSQL `room_sync` snapshot without creating another membership.

Run the complete local gate with `npm run check`. The M2-specific command and
migration coverage is in `tests/room-lobby.test.ts`,
`tests/room-commands.test.ts`, and `tests/m2-foundation.test.ts`.
