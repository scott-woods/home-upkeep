import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/** Mints an enrollment link with the real CLI script against the e2e local DB. */
export function enrollmentLink(name: string): string {
  const out = execFileSync(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'scripts/create-user.ts', name],
    { encoding: 'utf8', env: { ...process.env, PERSIST_TO: '.wrangler/e2e' } },
  );
  const m = /(http:\/\/localhost:\d+\/enroll\?token=\S+)/.exec(out);
  if (!m) throw new Error(`no link in output:\n${out}`);
  return m[1]!;
}

export async function virtualAuthenticator(context: BrowserContext, page: Page) {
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


/** A fresh browser context signed in as `name` (mints a recovery link if the user exists). */
export async function signedIn(browser: Browser, name: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await virtualAuthenticator(ctx, page);
  await page.goto(enrollmentLink(name));
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByText('Signed in as')).toContainText(name);
  return page;
}
