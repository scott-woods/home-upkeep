# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Home Upkeep: a private two-user PWA for chores, routines and tasks. `SPEC.md` is the source of truth for behavior (recurrence rules, completion safety/409 semantics, milestones, per-feature verification in §9). Milestones (a) deploy skeleton with passkey login and (b) chores and recurrence are implemented; build the rest in order (§8).

## Commands

Use `corepack pnpm ...` unless `corepack enable` has been run.

- `pnpm typecheck`: `tsc --noEmit`
- `pnpm test`: Vitest in the Workers runtime (`@cloudflare/vitest-plugin`, local D1 with all migrations applied). Single file: `pnpm test tests/integration/auth.test.ts`; single case: add `-t "name"`.
- `pnpm e2e`: Playwright with a virtual passkey authenticator (needs a built web app)
- `pnpm build:web` then `pnpm dev:worker`: local app (the worker serves `dist/web`). `pnpm dev:web` runs Vite alone.
- `pnpm migrate:local` / `pnpm migrate:remote`: apply D1 migrations
- `pnpm user:create "Name" [--remote]`: mint a single-use 24h enrollment link (also the recovery path for a lost passkey)
- `pnpm backup`: SQL export to gitignored `backups/`. Run before merging any migration.

Local setup needs `.dev.vars` copied from `.dev.vars.example` (local RP_ID/ORIGIN override `wrangler.toml`).

## Architecture

- **One Cloudflare Worker** (`src/worker/index.ts`, Hono) serves both the API and the static Svelte 5 SPA. `wrangler.toml` sets `run_worker_first = ["/api/*"]`; everything else is served from `dist/web` as assets with SPA fallback.
- **Middleware order in `index.ts` matters.** `requireSameOrigin` (CSRF check against `ORIGIN`) runs on all `/api/*`; `/api/auth` is mounted before `requireSession`, so any route registered after that point is authenticated. Unknown `/api/*` returns a JSON 404.
- **Auth**: passkeys only (`@simplewebauthn`), no passwords or email. Users are created only by the maintainer script, which issues an enrollment token. Sessions are random cookie tokens stored hashed (SHA-256) in D1 (180-day lifetime).
- **Passkeys bind to `RP_ID`/`ORIGIN` in `wrangler.toml`.** Changing the hostname forces re-enrolling both users. CI refuses to deploy if `REPLACE_ME` remains in that file.
- Tests run in-process via `app.request(path, init, env)` against real local D1 (`tests/integration`); `tests/setup.ts` applies migrations. Test bindings (`RP_ID=localhost`, etc.) are set in `vitest.config.ts`, not `wrangler.toml`.
- Frontend in `src/web` (Svelte 5, `api.ts` is the fetch wrapper, vite-plugin-pwa for the PWA).
- Chores (milestone b): recurrence/bucketing are pure functions in `src/shared/recurrence.ts` (unit-tested, injected `today`); routes in `src/worker/chores.ts` and `categories.ts`. Complete/undo are single guarded `DB.batch` writes (UPDATE guarded on the client's due date, INSERT gated on `changes() = 1`), which is what makes concurrent completes safe. `completed_on` rejects a same-day repeat when a completion leaves the due date unchanged. Dates are household-local `YYYY-MM-DD`; the API returns `today` so clients bucket on the server's date.
- Schema changes go in new numbered files under `migrations/`. CI applies them to remote D1 on deploy.

## CI/deploy

On push to `main`, CI runs typecheck, tests, e2e, then `build:web`, `migrate:remote` and `wrangler deploy` automatically. A merged migration therefore hits production immediately.
