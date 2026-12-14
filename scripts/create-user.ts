/**
 * Create a user (max 2) and print a one-time passkey enrollment link.
 * Running it again for an existing name mints a fresh link (recovery / new device).
 *
 *   pnpm user:create "Sam"            # local D1 (wrangler dev)
 *   pnpm user:create "Sam" --remote   # production D1
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB_NAME = 'home-upkeep';
const MAX_USERS = 2;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const LOCAL_ORIGIN = 'http://localhost:8787';

const args = process.argv.slice(2);
const remote = args.includes('--remote');
const name = args.find((a) => !a.startsWith('--'))?.trim();

if (!name || !/^[\p{L}\p{N} .'-]{1,40}$/u.test(name)) {
  console.error('Usage: pnpm user:create "<name>" [--remote]\n(name: 1-40 letters, digits, spaces, . \' -)');
  process.exit(1);
}

// Used by e2e tests to keep their local DB separate from the dev one.
const persistTo = process.env.PERSIST_TO;

const wranglerBin =fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

function d1(sql: string): Record<string, unknown>[] {
  const r = spawnSync(
    process.execPath,
    [
      wranglerBin, 'd1', 'execute', DB_NAME, remote ? '--remote' : '--local', '--json',
      ...(persistTo && !remote ? ['--persist-to', persistTo] : []),
      '--command', sql,
    ],
    { encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
  );
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    process.exit(1);
  }
  const parsed = JSON.parse(r.stdout) as { results: Record<string, unknown>[] }[];
  return parsed.flatMap((p) => p.results ?? []);
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

function origin(): string {
  if (!remote) return LOCAL_ORIGIN;
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const m = /^ORIGIN\s*=\s*"([^"]+)"/m.exec(toml);
  const value = m?.[1];
  if (!value || value.includes('REPLACE_ME')) {
    console.error('wrangler.toml ORIGIN is still a placeholder. Set the real hostname before enrolling anyone.');
    process.exit(1);
  }
  return value;
}

const base = origin();

let userId = Number(d1(`SELECT id FROM users WHERE name = ${q(name)} COLLATE NOCASE`)[0]?.id);
if (!userId) {
  const count = Number(d1('SELECT COUNT(*) AS n FROM users')[0]?.n);
  if (count >= MAX_USERS) {
    console.error(`Already ${count} users. This app is for exactly ${MAX_USERS} people; reuse an existing name.`);
    process.exit(1);
  }
  d1(`INSERT INTO users (name) VALUES (${q(name)})`);
  userId = Number(d1(`SELECT id FROM users WHERE name = ${q(name)} COLLATE NOCASE`)[0]?.id);
  console.log(`Created user "${name}".`);
}

// Invalidate any outstanding links for this user so only the newest one works.
d1(`UPDATE enrollment_tokens SET used_at = ${q(new Date().toISOString())} WHERE user_id = ${userId} AND used_at IS NULL`);

const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
d1(`INSERT INTO enrollment_tokens (token_hash, user_id, expires_at) VALUES (${q(hash)}, ${userId}, ${q(expires)})`);

console.log(`\nEnrollment link for ${name} (single use, expires ${expires}):\n\n  ${base}/enroll?token=${token}\n`);
