# M0 typed domain and privacy contract

This document is the implementation-facing companion to the [decision ledger](./m0-decision-ledger.md).
The executable contract is under [`src/domain`](../src/domain); tests use the command boundary
and sanitized snapshot boundary rather than UI state or provider-specific errors.

## State and transition contract

`RoomState` is a closed TypeScript union:

```text
lobby
letter_selection
answering
reveal
round_result
final_result
closed
expired
```

The complete transition table is [`MVP_STATE_TRANSITIONS`](../src/domain/state-machine.ts):

| State              | Command                | Actor guard    | Result / atomic effects                                                                                                                            |
| ------------------ | ---------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lobby`            | `game.start`           | host           | Require at least 2 members, choose round 1 candidate, create round, increment version, enter `letter_selection`.                                   |
| `letter_selection` | `letter.reshuffle`     | host           | Require expected version/candidate; reject current candidate only for this selection cycle; choose a different eligible candidate atomically.      |
| `letter_selection` | `letter.accept`        | host           | Require expected version/candidate; persist accepted letter, create one submission per member, enter `answering`.                                  |
| `answering`        | `answer.update_draft`  | that member    | Replace only that member’s draft answers; drafts never score.                                                                                      |
| `answering`        | `answer.submit`        | that member    | Finalize exactly one submission; subsequent edits/submits are rejected.                                                                            |
| `answering`        | `round.reveal`         | host           | Calculate every category/player score on the server, freeze all scores, add round totals, set index `0`, enter `reveal` in one atomic transaction. |
| `reveal`           | `reveal.next_category` | host           | Require expected zero-based index; increment index or, after the final category, enter `round_result`.                                             |
| `round_result`     | `round.next`           | host           | Create the next round and candidate, or after the last round enter `final_result`.                                                                 |
| `final_result`     | system `room.close`    | system         | Terminal close; no rematch command.                                                                                                                |
| Any active state   | system `room.expire`   | cleanup worker | Persist `expired` before later deletion; all joins/mutations reject thereafter.                                                                    |

Every state-changing path is wrapped by the service’s isolated aggregate mutation seam. A
failed guard or failed candidate selection is not committed. The production adapter must
map that seam to one PostgreSQL transaction/RPC with row locking and a version predicate.

### Guards and stable outcomes

1. Authenticate the anonymous actor.
2. Resolve the room and require room membership (except discovery create/join).
3. Require host role where the table says `host`; host is the persisted creator relation.
4. Reject `expired`/`closed` before any mutation.
5. Compare `expectedVersion`; return `STALE_STATE` on mismatch.
6. Compare `currentRoundNumber` (rounds are 1-based; lobby uses sentinel `0`).
7. Compare command-specific expected candidate/reveal index.
8. Require the listed state and apply all effects atomically.

Stable client-safe errors are defined in [`errors.ts`](../src/domain/errors.ts):
`NOT_ROOM_MEMBER`, `NOT_HOST`, `INVALID_STATE`, `STALE_STATE`,
`CURRENT_ROUND_MISMATCH`, `ROOM_EXPIRED`, `SUBMISSION_LOCKED`, and the remaining
provider-free domain codes. For mutations, a duplicate actor+idempotency key replays the
original receipt; the same key with a different mutation returns `IDEMPOTENCY_KEY_REUSED`.
A retryable empty letter pool returns `NO_ELIGIBLE_LETTER` without changing the room.

## Command envelope

The discriminated union [`MvpCommand`](../src/domain/commands.ts) requires:

- `actor.authUserId` and `actor.sessionId` from an authenticated anonymous session;
- `roomId` plus `currentRoundNumber` for room gameplay commands (`room.create`/`room.join`
  use a discovery code and have null room/round identity);
- `expectedVersion` for state-changing room commands, with `null` only where a version is
  not applicable (create, discovery join, sync, reconnect);
- a client-generated `idempotencyKey` on every command;
- command-specific expected candidate or zero-based reveal index where a version alone is
  not an adequate user-intent guard.

The server computes accepted letters, submitted status, normalized values, score, reveal
index, host authorization, and leaderboard. No client score or role field is trusted.
`room.sync` is not receipt-cached: even when its key is reused, it returns the latest
authoritative snapshot and lazily persists elapsed expiry before projecting that snapshot.
It does not infer state from browser history. Timeouts must sync before retrying.

## Letter pool

[`letters.ts`](../src/domain/letters.ts) publishes `PLAYABLE_LETTER_POOL_VERSION =
abc-5-dasar-v1` and the exact 23-letter pool. Availability subtracts accepted letters from
prior rounds, current-cycle rejected candidates, and the current candidate. Rejections are
not added to `acceptedLetters`. Candidate generation is server-side and injectable only for
deterministic tests.

## Reveal and score freeze

Scoring is calculated by [`calculateFrozenRoundScores`](../src/domain/scoring.ts):

- unsubmitted/draft or empty normalized answer: `0`;
- one submitted non-empty normalized value: `50`;
- a normalized value submitted by at least two players: `100` for each member.

At `round.reveal`, answer scores, category scores, player round totals, cumulative player
totals, `scoresFrozen`, `revealedAt`, room state, and `currentRevealIndex = 0` commit together.
A subsequent command cannot recalculate or edit that round. The snapshot projection then
selects exactly one category by the zero-based index. The next category is absent until the
host’s successful `reveal.next_category`; the round leaderboard appears only at
`round_result` after the final category.

## Sanitized snapshots

[`SanitizedSnapshot`](../src/domain/snapshots.ts) is a state-discriminated union with these
fields:

| State              | Exposed fields                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `lobby`            | room header/version, display-name/host/presence player summaries, ordered category summaries                                      |
| `letter_selection` | lobby-safe fields plus current round number and authoritative candidate letter; no submissions/scores                             |
| `answering`        | room/categories/accepted letter, other players’ `hasSubmitted` flags, and the requesting player’s own raw/normalized draft only   |
| `reveal`           | current round/letter, zero-based index, current category, current-category answer groups, and current-category frozen scores only |
| `round_result`     | current round/letter, per-player round scores, cumulative deterministic leaderboard                                               |
| `final_result`     | player summaries and cumulative final leaderboard                                                                                 |
| `closed`/`expired` | terminal room header and non-secret player summaries; no answer projection                                                        |

The answering schema has no field for another player’s raw value, normalized value, score,
group, or future-category answer. The reveal schema has no list of all categories or all
answers; its single `currentCategory` and `groups` are rebuilt from the authoritative index.
Raw user text is serialized as text fields only—never HTML/Markdown.

## Reconnect and lifecycle

- `session.reconnect` looks up membership by authenticated anonymous `authUserId` only;
  it restores the existing player and host relation and never accepts a display name.
- Disconnect marks presence `reconnecting` through the configurable five-minute grace; it
  does not remove membership, scores, or host role. The membership remains authoritative
  until room expiry, so a late identity-preserving reconnect is still unambiguous.
- `sessionLostPath()` returns `reattachByDisplayName: false` and the only next actions
  `room.create`/`room.join` when browser identity is unavailable.
- Meaningful commands move `lastMeaningfulActivityAt` and the 24-hour `expiresAt`. At or
  after that deadline, the next room access or `cleanupExpiredRooms` persists `expired`;
  joins/mutations then reject, while member sync returns the expired snapshot. Cleanup
  deletes only after the one-hour buffer and runs on a daily scheduler in production.
  Mutation receipts are held outside room deletion and remain replayable through expiry.

## Schema, RLS, and provider boundary

The typed entity/uniqueness fixture is [`schema-contract.ts`](../src/domain/schema-contract.ts)
and the SQL acceptance fixture is [`supabase/migrations/0001_m0_contract.sql`](../supabase/migrations/0001_m0_contract.sql).
They cover `Room`, `Player`, `Category`, `Round`, `Submission`, and `Answer`:

- room code; room+normalized name; room+auth identity; room+join order;
- room+normalized category and room+sort order;
- room+round number; round+player submission; submission+category answer;
- owner-only raw submission/answer reads before reveal;
- server-only mutation policies; a safe snapshot RPC is the only room-wide answer projection.

Supabase projects and environment configuration are separate. `ap-southeast-1` is the
configurable default for the first playtest audience. Provider failures are translated to
`SERVICE_UNAVAILABLE`; auth tokens, database details, answer text, and server secrets do
not enter client-safe errors or operational logs. Rate limits are conservative, configurable,
and server-side.

## Review and test seam

Run `npm run check` for formatting, strict typecheck, unit/integration tests, the privacy and
security suite, and the client-secret scan. Tests intentionally exercise commands plus
sanitized snapshots; pure tests cover normalization, scoring, pool availability, room-code
generation/collision, and leaderboard ordering. No launcher, UI, realtime transport,
Supabase deployment, or later milestone is included in M0.
