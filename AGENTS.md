# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

- Add durable project-specific notes here as they are discovered through real work.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.

## M0 contract

- The durable ABC 5 Dasar policy ledger and implementation contract are `docs/m0-decision-ledger.md` and `docs/m0-domain-contract.md`; the full local gate is `npm run check`.
- The M0 implementation is intentionally contract-only under `src/domain` with Supabase/RLS acceptance fixtures under `supabase/migrations`; do not infer a UI or realtime implementation from it.
- The M1 application/provider boundary and CLI workflow are documented in `docs/m1-foundation.md`; the complete local gate is `npm run check`.
- The M2 room/lobby RPC, HTTP, and realtime boundary is documented in `docs/m2-rooms-lobby.md`; its provider migration is `supabase/migrations/0003_m2_rooms_lobby.sql` and the complete local gate remains `npm run check`.
- The M3 authoritative round/letter RPC and UI boundary is documented in `docs/m3-rounds-letter-selection.md`; its provider migration is `supabase/migrations/0004_m3_round_letter_selection.sql` and the complete local gate remains `npm run check`.
- The M4 secret-answering RPC/UI boundary is documented in `docs/m4-answering.md`; its provider migration is `supabase/migrations/0005_m4_answering.sql` and the complete local gate remains `npm run check`.
- The M5 reveal/scoring/results RPC/UI boundary is documented in `docs/m5-reveal-results.md`; its provider migration is `supabase/migrations/0006_m5_reveal_results.sql` and the complete local gate remains `npm run check`.
- The M6 realtime resilience, reconnect, rate-limit, and bounded cleanup boundary is documented in `docs/m6-resilience.md`; its provider migration is `supabase/migrations/0007_m6_resilience.sql` and the complete local gate remains `npm run check`.
- The M7 UX/accessibility/localization/observability boundary is documented in `docs/m7-ux-accessibility-observability.md`; the complete local gate remains `npm run check`.
- M8 local evidence and controlled-rollout exceptions are recorded in `docs/m8-release-validation.md`; do not treat local-only, hosted-browser, or human-playtest gaps as passing.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
