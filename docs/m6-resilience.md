# M6 realtime resilience and room lifecycle

M6 keeps PostgreSQL and the sanitized `room_sync` RPC authoritative. The browser
uses Supabase Broadcast only for a small `room.invalidate` hint (an optional
room version) and Presence only for `online`, `reconnecting`, or `offline`
connection signals. Neither transport carries answers, scores, submissions,
letters, host authority, or transitions.

## Restore and version rules

On initial load, refresh, anonymous-session restoration, channel reconnect, or
an uncertain command result, the browser restores the existing anonymous Auth
identity, calls `room_reconnect` when membership is available, fetches
`room_sync`, applies only a snapshot whose room version is at least the newest
rendered version, and then subscribes to `room:<room-id>`. A missing membership
is never reattached by display name. `actorPlayerId` in the sync envelope is
only the authenticated caller's own membership marker.

A Broadcast or Presence event never patches React state. A newer invalidation
causes a snapshot resync; an older or duplicate invalidation is ignored and a
version jump is treated as a gap. Command transport uncertainty first checks
`room_sync` and retries the same idempotency key, so a committed transaction is
replayed rather than applied twice. Provider failures are reduced to stable
client-safe errors.

Presence/disconnect changes do not remove a player, change scores or
submissions, migrate the host, or elect a replacement. A disconnected host is
shown as reconnecting/offline and retains host controls after the same
anonymous identity reconnects. A player who stays offline simply has no
submitted row for a later round and receives the server's existing zero-score
behavior.

Each browser context refreshes a 90-second connection lease every 30 seconds.
The serialized status RPC prunes expired leases and derives the shared player's
status across all remaining contexts: any online context keeps the player
online, otherwise an active context means reconnecting, and only the absence of
active contexts means offline. Channel recovery keeps that context reconnecting,
resyncs the authoritative snapshot, replaces a closed channel after bounded
exponential backoff, and promotes it to online only after Presence tracking
succeeds.

## Rate limits and provider setup

M6 applies bounded actor/window limits in `room_rate_limit_buckets` for room
creation, repeated join attempts, and gameplay commands. Durable command
receipts are checked first, so legitimate retries with the same key remain
idempotent. The public result is `RATE_LIMITED`; provider details are not
returned. Supabase Auth's built-in anonymous-user limit in
`supabase/config.toml` is the provider-side guard for anonymous identity
creation; the application does not expose Auth secrets or attempt to replace
that provider limiter.

## Temporary-room cleanup

Room activity extends `expires_at` by 24 hours; Presence/connection updates do
not. Commands and sync lazily mark elapsed rooms as `expired`, and joins or
mutations then return `ROOM_EXPIRED`. The bounded, repeatable cleanup function
marks due rooms first and deletes only expired rooms after its one-hour safety
buffer; closed and active rooms are never selected. Receipts are retained by
their nullable room relationship. Realtime channels are ephemeral Supabase
resources, so deleting a room leaves no application-owned channel record to
sweep.

Inspect and apply the ordered chain with the Supabase CLI:

```sh
supabase migration list
supabase db reset
supabase db lint
supabase db query --local "select public.cleanup_expired_rooms(100);"
supabase db query --local "select public.cleanup_connection_contexts(100);"
# For a linked project, review first, then use:
supabase db push
supabase db query --linked "select public.cleanup_expired_rooms(100);"
supabase db query --linked "select public.cleanup_connection_contexts(100);"
```

The cleanup queries are the documented scheduler/CLI path for the MVP. Run room
cleanup daily and connection-context cleanup every minute from an external
scheduler only when the project owner has approved that
scheduler; no worker, queue, Redis, or custom realtime service is required.
The complete application gate remains `npm run check`.
