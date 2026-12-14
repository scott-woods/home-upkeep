/**
 * Export the production D1 database to backups/home-upkeep-YYYY-MM-DD.sql.
 * Run before any deploy that includes a migration, and at least monthly.
 * Store the file outside the repo and outside Cloudflare. It contains household data.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const wranglerBin = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const dir = fileURLToPath(new URL('../backups', import.meta.url));
mkdirSync(dir, { recursive: true });

const date = new Date().toISOString().slice(0, 10);
const out = `${dir}/home-upkeep-${date}.sql`;

const r = spawnSync(
  process.execPath,
  [wranglerBin, 'd1', 'export', 'home-upkeep', '--remote', '--output', out],
  { stdio: 'inherit', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
);
if (r.status !== 0) {
  console.error('Backup FAILED.');
  process.exit(1);
}

const size = statSync(out).size;
if (size === 0) {
  console.error(`Backup FAILED: ${out} is empty.`);
  process.exit(1);
}
console.log(`\nBackup written: ${out} (${size} bytes)\nCopy it somewhere outside this repo and outside Cloudflare.`);
