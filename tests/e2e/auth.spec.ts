import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/** Mints an enrollment link with the real CLI script against the e2e local DB. */
function enrollmentLink(name: string): string {
  const out = execFileSync(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'scripts/create-user.ts', name],
    { encoding: 'utf8', env: { ...process.env, PERSIST_TO: '.wrangler/e2e' } },
  );
  const m = /(http:\/\/localhost:\d+\/enroll\?token=\S+)/.exec(out);
  if (!m) throw new Error(`no link in output:\n${out}`);
  return m[1]!;
}

async function virtualAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

test('enroll, stay logged in, log out, log back in', async ({ page, context }) => {
  const link = enrollmentLink('Sam');
  await virtualAuthenticator(context, page);

  await page.goto(link);
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByText('Signed in as')).toContainText('Sam');
  await expect(page.getByText('America/New_York')).toBeVisible();

  // Session survives a reload.
  await page.reload();
  await expect(page.getByText('Signed in as')).toContainText('Sam');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Signed in as')).toContainText('Sam');
});

test('an enrollment link cannot be used twice', async ({ browser }) => {
  const link = enrollmentLink('Alex');

  const ctx1 = await browser.newContext();
  const p1 = await ctx1.newPage();
  await virtualAuthenticator(ctx1, p1);
  await p1.goto(link);
  await p1.getByRole('button', { name: 'Create passkey' }).click();
  await expect(p1.getByText('Signed in as')).toContainText('Alex');

  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await virtualAuthenticator(ctx2, p2);
  await p2.goto(link);
  await p2.getByRole('button', { name: 'Create passkey' }).click();
  await expect(p2.getByRole('alert')).toContainText(/invalid or expired/i);
  await expect(p2.getByText('Signed in as')).toHaveCount(0);
});

test('create-user matches existing names case-insensitively', async () => {
  const count = () =>
    execFileSync(
      process.execPath,
      [
        'node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'home-upkeep', '--local', '--json',
        '--persist-to', '.wrangler/e2e', '--command', 'SELECT COUNT(*) AS n FROM users',
      ],
      { encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
    );
  enrollmentLink('Sam');
  const before = count();
  // With Sam and Alex present the cap is full, so a duplicate would make the script exit non-zero.
  enrollmentLink('sAM');
  enrollmentLink('ALEX');
  expect(count()).toBe(before);
});

test('shows the offline state instead of pretending to save', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Offline. Changes are not saved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
});
