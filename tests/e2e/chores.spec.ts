import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './helpers';

// The e2e DB persists between runs, so titles carry a per-run suffix.
const run = Date.now().toString(36);
const T = (t: string) => `${t} ${run}`;

function iso(offsetDays: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

async function seed(page: Page, body: Record<string, unknown>) {
  const res = await page.request.post('/api/chores', { data: body });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { chore: { id: number; due_date: string } }).chore;
}

const floating = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  schedule_type: 'floating',
  interval_n: 1,
  interval_unit: 'week',
  ...extra,
});

test('sections, filters, complete + undo, detail history, archive', async ({ browser }) => {
  const sam = await signedIn(browser, 'Sam');
  const me = (await (await sam.request.get('/api/me')).json()) as { user: { id: number } };
  const cat = (await (await sam.request.post('/api/categories', { data: { name: T('Kitchen') } })).json()) as {
    category: { id: number };
  };

  // Offsets are wide so a UTC/household-timezone mismatch can't move them across a bucket.
  await seed(sam, floating(T('Overdue thing'), { due_date: iso(-5) }));
  await seed(sam, floating(T('Upcoming thing'), { due_date: iso(10), category_id: cat.category.id }));
  await seed(sam, floating(T('Mine thing'), { due_date: iso(12), assignee_id: me.user.id }));
  await sam.reload();

  const overdue = sam.getByRole('heading', { name: 'Overdue' });
  await expect(overdue).toBeVisible();
  await expect(sam.getByRole('heading', { name: 'Upcoming' })).toBeVisible();
  await expect(sam.locator('.title', { hasText: T('Overdue thing') })).toBeVisible();

  // Filters.
  await sam.getByLabel('Category').selectOption({ label: T('Kitchen') });
  await expect(sam.getByText(T('Upcoming thing'))).toBeVisible();
  await expect(sam.locator('.title', { hasText: T('Overdue thing') })).toHaveCount(0);
  await sam.getByLabel('Category').selectOption({ label: 'All categories' });
  await sam.getByLabel('Assignee').selectOption('mine');
  await expect(sam.getByText(T('Mine thing'))).toBeVisible();
  await sam.getByLabel('Assignee').selectOption('all');

  // Complete moves it out of Overdue; Undo brings it back.
  await sam.getByRole('button', { name: `Complete ${T('Overdue thing')}` }).click();
  await expect(sam.getByRole('status')).toContainText(`Done: ${T('Overdue thing')}`);
  await expect(sam.getByRole('heading', { name: 'Overdue' })).toHaveCount(0);
  await sam.getByRole('button', { name: 'Undo' }).click();
  await expect(sam.getByRole('heading', { name: 'Overdue' })).toBeVisible();

  // Complete again, then check the detail history.
  await sam.getByRole('button', { name: `Complete ${T('Overdue thing')}` }).click();
  await sam.locator('.title', { hasText: T('Overdue thing') }).click();
  await expect(sam.getByText(/Last done .* by Sam/)).toBeVisible();

  // Archive.
  sam.once('dialog', (d) => void d.accept());
  await sam.getByRole('button', { name: 'Archive chore' }).click();
  await expect(sam.locator('.title', { hasText: T('Overdue thing') })).toHaveCount(0);
});

test('create and edit through the UI', async ({ browser }) => {
  const sam = await signedIn(browser, 'Sam');
  await sam.getByRole('button', { name: 'Add chore' }).click();
  await sam.getByLabel('Title').fill(T('Change air filter'));
  await sam.getByLabel('Notes').fill('16x25x1');
  await sam.getByLabel('Unit').selectOption('month');
  await sam.getByRole('button', { name: 'Save' }).click();
  await expect(sam.locator('.title', { hasText: T('Change air filter') })).toBeVisible();

  await sam.locator('.title', { hasText: T('Change air filter') }).click();
  await expect(sam.getByText('16x25x1')).toBeVisible();
  await sam.getByRole('button', { name: 'Edit' }).click();
  await sam.getByLabel('Title').fill(T('Change HVAC filter'));
  await sam.getByRole('button', { name: 'Save' }).click();
  await expect(sam.getByRole('heading', { name: T('Change HVAC filter') })).toBeVisible();
});

test('two users: loser sees "Already done by", and the other phone syncs on refresh', async ({ browser }) => {
  const sam = await signedIn(browser, 'Sam');
  const alex = await signedIn(browser, 'Alex');
  await seed(sam, floating(T('Race chore'), { due_date: iso(-2) }));
  await sam.reload();
  await alex.reload();

  await sam.getByRole('button', { name: `Complete ${T('Race chore')}` }).click();
  await expect(sam.getByRole('status')).toContainText(`Done: ${T('Race chore')}`);

  // Alex still shows the old state until refresh; completing it is rejected with a name.
  await alex.getByRole('button', { name: `Complete ${T('Race chore')}` }).click();
  await expect(alex.getByRole('status')).toContainText('Already done by Sam');

  // A fresh load shows the new due date and no longer lists it as overdue.
  await alex.reload();
  await expect(alex.locator('.title', { hasText: T('Race chore') })).toBeVisible();
  const list = (await (await alex.request.get('/api/chores')).json()) as {
    today: string;
    chores: { title: string; due_date: string }[];
  };
  expect(list.chores.find((c) => c.title === T('Race chore'))!.due_date > list.today).toBe(true);
});

test('offline disables writes', async ({ browser }) => {
  const sam = await signedIn(browser, 'Sam');
  await sam.context().setOffline(true);
  await expect(sam.getByText('Offline. Changes are not saved.')).toBeVisible();
  await expect(sam.getByRole('button', { name: 'Add chore' })).toBeDisabled();
});
