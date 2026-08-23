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
