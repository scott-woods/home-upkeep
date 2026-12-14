import { applyD1Migrations, env } from 'cloudflare:test';
import type { Env } from '../src/worker/env';

// Applies every file in /migrations to the empty test DB. If a migration is broken,
// every integration test fails here, which doubles as the "migrations apply cleanly" check.
const e = env as unknown as Env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);
