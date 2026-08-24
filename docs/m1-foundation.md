# M1 application and Supabase foundation

M1 adds the smallest runnable App Router surface, the provider boundary, and a
sanitized room snapshot seam. It does **not** add room creation/join, lobby
controls, gameplay, or a generic game engine. The M0 policy ledger and domain
contract remain authoritative.

## Local setup

1. Copy the safe template and fill it with the local Supabase URL and
   publishable key supplied for the worktree:

   ```sh
   cp .env.example .env.local
   ```

   `.env.local` is ignored and must never be committed, pasted into an issue,
   logged, uploaded, or included in screenshots. Keep local, preview/staging,
   and production Supabase projects and environment variables separate. Only
   `NEXT_PUBLIC_SUPABASE_URL` and
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are accepted by the application.

2. Initialize or inspect the local Supabase project with the CLI:

   ```sh
   supabase init
   supabase start
   supabase status
   supabase db reset
   supabase migration list
   supabase db lint
   ```

   `supabase/config.toml` enables Anonymous Auth and Realtime for local work.
   Anonymous sign-in is the only M1 identity flow; no email/password or social
   provider UI is configured.

3. Run the application and checks:

   ```sh
   npm ci
   npm run dev
   npm run check
   ```

   `npm run check` runs formatting, strict typecheck, lint, all Vitest suites,
   the tracked-file client-secret scan, a production build, and a scan of the
   built client files.

## Migrations and generated types

Migrations are applied in filename order. The M0 schema/policy fixture is
`0001_m0_contract.sql`; `0002_m1_foundation.sql` adds deployment indexes,
relationship constraints, timestamps, immutable browser privileges, the
state-aware `room_sync` RPC, and the lazy expiry projection.

For a linked non-local project, review the target first and then apply the
committed migration chain:

```sh
supabase link --project-ref "$SUPABASE_PROJECT_REF"
supabase migration list
supabase db push
supabase db lint
```

Linking and pushing require the captain's project access/token and database
password through the CLI's normal credential flow. Do not put those values in
this repository or in chat. When the local database is running, the typed
client contract can be refreshed and reviewed with:

```sh
supabase gen types typescript --local > src/lib/supabase/database.types.ts
npm run typecheck
```

A generated-type refresh must preserve the public `room_sync` function type and
must not add credentials or auth tokens to the generated file.

## RLS and privacy verification

All six foundation tables have RLS enabled. Existing M0 policy names are kept
as the audit ledger: member metadata/self-owner reads are represented there,
while base-table privileges for `anon` and `authenticated` are revoked in the
M1 migration. The browser therefore cannot select broad rows or insert/update/
delete authoritative fields. The server-side `room_sync` security-definer
function authenticates through `auth.uid()`, resolves room membership, and
returns only the state-specific projection in the M0 contract. A missing room
and a non-member are both returned as the same `{ "kind": "not_found" }`
response.

Verify the local chain and policies through the executable tests rather than
copying SQL into an application query:

```sh
npm run test:unit
npm run test:integration
npm run security
```

The sync endpoint is `POST /api/room/sync`. Its request envelope is:

```json
{
  "roomId": "uuid",
  "currentRoundNumber": null,
  "idempotencyKey": "client-generated-retry-key"
}
```

The actor is taken from the authenticated anonymous Supabase session, never
from the request body. The endpoint returns a typed sanitized snapshot or the
non-leaking `not_found` result; provider errors become the stable
`SERVICE_UNAVAILABLE` error and are not serialized.

## Realtime boundary

`src/features/room/realtime.ts` creates a Supabase channel named
`room:<room-id>` with two deliberately narrow uses:

- Broadcast event `room.invalidate` has no state payload (M6 may add only the
  numeric room version) and tells the client to call `room.sync`.
- Presence tracks only `online`, `reconnecting`, or `offline` connection
  status.

Realtime is an invalidation/connection hint, not a second state store. No
answers, scores, room authority, custom WebSocket server, or realtime-only
state is sent. PostgreSQL and the sanitized RPC remain authoritative.
