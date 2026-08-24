# M5 reveal and results

M5 extends the M4 answer boundary with
`supabase/migrations/0006_m5_reveal_results.sql`. The only browser write paths
for scoring and round transitions are the authenticated `round_reveal`,
`reveal_next_category`, and `round_next` RPCs, exposed through the matching room
routes.

## Reveal contract

`round_reveal` is host-only and locks the room before calculating scores. The
submission set visible at that transaction boundary is immutable: submitted,
non-empty normalized values are grouped server-side, unique values score 50,
shared values score 100, and empty or unsubmitted values score 0. Answer,
category, and round totals are frozen before the room enters `reveal`; later
answer mutations are rejected. Retries replay the actor-scoped receipt.

During reveal, `room_sync` returns only the current category’s submitted,
non-empty groups and frozen category scores. Normalized values drive grouping
and group order; the smallest raw value is the display representative. Both
comparisons use ascending UTF-8 byte order (PostgreSQL `C` collation), so the
domain and provider projections are locale-independent. Player IDs within a
group follow join order with ID as the tie-breaker. The host alone may advance
the zero-based reveal index. The final advance atomically enters
`round_result`.

## Results and round progression

Round results contain both the authoritative current-round scores and the
cumulative leaderboard. Only the host may call `round_next`; it preserves the
accepted-letter ledger and creates the next round through the existing M3
letter-selection path. After the configured final round it enters
`final_result` directly. Final results have no rematch or restart action; the
browser can only return to the launcher.

All M5 mutations carry room/version/round (and reveal-index where applicable)
guards and idempotency keys. Reconnect and refresh use `room_sync`, so every
member receives the same authoritative index, scores, and leaderboard without
answer content leaking before its category is revealed. Run `npm run check` for
the complete local gate.
