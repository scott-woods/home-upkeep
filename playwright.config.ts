import { defineConfig, devices } from '@playwright/test';

const PORT = 8787;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://localhost:${PORT}`,
    ...devices['iPhone 14'],
    // Chromium engine so the WebAuthn virtual authenticator (CDP) is available.
    defaultBrowserType: 'chromium',
  },
  webServer: {
    // Fresh local DB each run, isolated from the dev one in .wrangler/state.
    command:
      `node -e "require('fs').rmSync('.wrangler/e2e',{recursive:true,force:true})" && ` +
      'corepack pnpm build:web && corepack pnpm exec wrangler d1 migrations apply home-upkeep --local --persist-to .wrangler/e2e && ' +
      `corepack pnpm exec wrangler dev --port ${PORT} --persist-to .wrangler/e2e --var RP_ID:localhost --var ORIGIN:http://localhost:${PORT}`,
    url: `http://localhost:${PORT}/api/me`,
    // /api/me answers 401 once the Worker is up, which counts as ready.
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
