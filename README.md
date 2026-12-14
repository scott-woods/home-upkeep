# Home Upkeep

Private two-person PWA for chores, routines and tasks. See [SPEC.md](SPEC.md).
Stack: Cloudflare Workers + D1, Hono, Svelte 5, passkey login.

Use `corepack pnpm ...` (or run `corepack enable` once to get plain `pnpm`).

## Develop

```sh
pnpm install
cp .dev.vars.example .dev.vars   # local RP_ID/ORIGIN; overrides wrangler.toml, gitignored
pnpm migrate:local
pnpm build:web
pnpm dev:worker
pnpm user:create "Sam"        # prints a one-time enrollment link for the local app
```

`pnpm test` runs unit/integration tests (Workers runtime, local D1). `pnpm e2e` runs Playwright
with a virtual passkey authenticator.

## Users and recovery

Exactly two users, created only by the maintainer:

```sh
pnpm user:create "Sam" --remote   # new user, or a fresh link for an existing one
```

The link is single use and expires in 24 hours. Minting a new link invalidates older ones.
New phone or lost passkey: run the same command again.

## Backups (required)

```sh
pnpm backup    # writes backups/home-upkeep-YYYY-MM-DD.sql
```

- Run it before merging any change that includes a migration, and at least monthly.
- Copy the file outside this repo and outside Cloudflare. It holds household data and is gitignored.
- D1 Time Travel is a second safety net (7 days on the free plan, confirm current figure).
- Restore drill: `wrangler d1 execute home-upkeep --local --file backups/<file>.sql`, then run the app locally.

## Deploy

CI deploys on push to `main` (needs repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).
Passkeys are bound to `RP_ID`/`ORIGIN` in `wrangler.toml`. Changing the hostname means re-enrolling both users.
