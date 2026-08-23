# M3 rounds and letter selection

M3 makes the first gameplay transition authoritative on PostgreSQL. The deployment
migration is `supabase/migrations/0004_m3_round_letter_selection.sql`; it extends
M2 receipts and round metadata, replaces `room_start`, and adds the
`letter_reshuffle` and `letter_accept` RPCs. Browser roles still receive only the
state-aware `room_sync` projection.

## Selection contract

`game.start` locks the room, requires the authenticated persisted host, lobby
state, and at least two members, then creates exactly round 1 and transitions the
room to `letter_selection`. Its actor+idempotency-key receipt replays the original
snapshot without creating another round.

Candidates come from the versioned M0 pool `ABCDEFGHIJKLMNOPRSTUVWY`. A
reshuffle requires the current room version, round number, and candidate; it
records the rejected candidate on the current round, increments the selection
cycle, and chooses a different available letter. Rejections reset with a later
round and never enter the accepted-letter ledger. Accept uses the same guards,
records the accepted letter in both round and room state, creates the durable
submission/answer seam for every member, and enters `answering` atomically.

The client UI treats the displayed candidate and its optional animation as a
server snapshot. Refresh/reconnect calls `room_sync`; it never derives a letter
or sends an animation command. Host-only controls use `/api/room/start`,
`/api/room/reshuffle`, and `/api/room/accept` with retry-stable command keys.

Run `npm run check` for formatting, typecheck, lint, all tests, secret scans, the
production build, and the built-client scan. M3 provider/RLS coverage is in
`tests/m3-foundation.test.ts`; the domain transition and privacy coverage remains
in `tests/state-machine.integration.test.ts` and `tests/privacy.test.ts`.
