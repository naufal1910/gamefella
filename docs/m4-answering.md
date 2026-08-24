# M4 secret answering, drafts, and submission

M4 extends the M3 provider boundary with
`supabase/migrations/0005_m4_answering.sql`. The only browser write paths for
answer data are the authenticated `answer_update_draft` and `answer_submit`
RPCs, exposed through `/api/room/draft` and `/api/room/submit`.

## Answer contract

Every accepted letter creates one draft submission per room member and one
answer row per configured category. Draft updates are owner-bound through
`auth.uid()`, the room membership, current round, `answering` state, and the
optimistic room version. The server validates plain text values at 80 Unicode
characters, stores the raw value, and derives normalized text by trimming,
lowercasing, and collapsing repeated whitespace. Empty values are valid.
The browser input guard and visible counter use the same Unicode code-point
limit. Invalid input is validated before any answer row or version is changed.

A final submit locks the owner’s existing submission and is idempotent through
the actor-scoped command receipt. A later draft or submit command is rejected
with `SUBMISSION_LOCKED`; duplicate retries replay the original sanitized
answering snapshot. No score is calculated by either M4 command.

During `answering`, `room_sync` returns the requesting member’s own raw and
normalized draft plus other members’ submitted flags. The host follows the
same owner path as every other player. Base-table privileges remain revoked;
RLS owner policies are defense in depth, and raw answer values never enter a
room-wide payload, error, or log.

Run `npm run check` for the complete local gate. Provider privacy, validation,
retry, reconnect, and privilege coverage is in `tests/m4-foundation.test.ts`;
RPC adapter coverage is in `tests/m4-commands.test.ts`.
