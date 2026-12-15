import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/worker/index';
import { nowIso, randomToken, sha256Hex } from '../../src/worker/crypto';
import { todayInTz } from '../../src/worker/dates';
import { addDays, weekdayOf } from '../../src/shared/recurrence';
import type { Chore, ConflictBody } from '../../src/shared/types';

const E = env as unknown as import('../../src/worker/env').Env;
const today = () => todayInTz(E.HOUSEHOLD_TZ);

interface Who {
  id: number;
  cookie: string;
}

async function makeUser(name: string): Promise<Who> {
  const res = await E.DB.prepare('INSERT INTO users (name) VALUES (?)').bind(name).run();
  const id = Number(res.meta.last_row_id);
  const token = randomToken();
  await E.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), id, nowIso(3_600_000))
    .run();
  return { id, cookie: `session=${token}` };
}

function req(who: Who | null, method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      headers: {
        ...(who ? { cookie: who.cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body),
    },
    E,
  );
}

let A: Who;
let B: Who;

beforeEach(async () => {
  await E.DB.batch([
    E.DB.prepare('DELETE FROM chore_completions'),
    E.DB.prepare('DELETE FROM chores'),
    E.DB.prepare('DELETE FROM categories'),
    E.DB.prepare('DELETE FROM sessions'),
    E.DB.prepare('DELETE FROM users'),
  ]);
  A = await makeUser('Alex');
  B = await makeUser('Blair');
});

async function create(who: Who, body: Record<string, unknown>): Promise<Chore> {
  const res = await req(who, 'POST', '/api/chores', body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { chore: Chore }).chore;
}

const floating = (extra: Record<string, unknown> = {}) => ({
  title: 'Vacuum',
  schedule_type: 'floating',
  interval_n: 1,
  interval_unit: 'week',
  ...extra,
});
const fixed = (extra: Record<string, unknown> = {}) => ({
  title: 'Trash',
  schedule_type: 'fixed',
  interval_n: 1,
  weekday: 1,
  ...extra,
});

describe('auth', () => {
  it.each([
    ['GET', '/api/chores'],
    ['POST', '/api/chores'],
    ['GET', '/api/chores/1'],
    ['PATCH', '/api/chores/1'],
    ['POST', '/api/chores/1/archive'],
    ['POST', '/api/chores/1/complete'],
    ['POST', '/api/chores/1/undo'],
    ['GET', '/api/categories'],
    ['POST', '/api/categories'],
    ['DELETE', '/api/categories/1'],
  ])('%s %s requires a session', async (method, path) => {
    expect((await req(null, method, path, {})).status).toBe(401);
  });
});

describe('CRUD', () => {
  it('creates a floating chore due today + interval', async () => {
    const c = await create(A, floating({ notes: 'filter 16x25x1' }));
    expect(c.due_date).toBe(addDays(today(), 7));
    expect(c.notes).toBe('filter 16x25x1');
    expect(c.last_done_at).toBeNull();
  });

  it('creates a fixed chore on the next matching weekday, or anchors to a given date', async () => {
    const c = await create(A, fixed());
    expect(weekdayOf(c.due_date)).toBe(1);
    expect(c.interval_unit).toBe('week');
    const d = await create(A, fixed({ weekday: 3, due_date: '2030-01-05' })); // a Saturday
    expect(d.weekday).toBe(6);
  });

  it('validates input', async () => {
    for (const bad of [
      {},
      floating({ title: '  ' }),
      floating({ interval_n: 0 }),
      floating({ interval_unit: 'fortnight' }),
      floating({ due_date: '2026-02-30' }),
      floating({ category_id: 999 }),
      floating({ assignee_id: 999 }),
      { title: 'x', schedule_type: 'fixed' },
    ]) {
      expect((await req(A, 'POST', '/api/chores', bad)).status).toBe(400);
    }
  });

  it('lists with today, categories, users; archived are hidden', async () => {
    const cat = (await (await req(A, 'POST', '/api/categories', { name: 'Kitchen' })).json()) as {
      category: { id: number };
    };
    const c1 = await create(A, floating({ category_id: cat.category.id, assignee_id: B.id }));
    const c2 = await create(A, floating({ title: 'Gone' }));
    expect((await req(A, 'POST', `/api/chores/${c2.id}/archive`)).status).toBe(200);
    const list = (await (await req(B, 'GET', '/api/chores')).json()) as {
      today: string;
      chores: Chore[];
      categories: unknown[];
      users: unknown[];
    };
    expect(list.today).toBe(today());
    expect(list.chores.map((c) => c.id)).toEqual([c1.id]);
    expect(list.chores[0]!.assignee_id).toBe(B.id);
    expect(list.categories).toHaveLength(1);
    expect(list.users).toHaveLength(2);
  });

  it('edits fields; clearing category with null works', async () => {
    const cat = (await (await req(A, 'POST', '/api/categories', { name: 'HVAC' })).json()) as {
      category: { id: number };
    };
    const c = await create(A, floating({ category_id: cat.category.id }));
    const res = await req(A, 'PATCH', `/api/chores/${c.id}`, {
      title: 'Vacuum all',
      category_id: null,
      assignee_id: A.id,
    });
    const out = ((await res.json()) as { chore: Chore }).chore;
    expect(out).toMatchObject({ title: 'Vacuum all', category_id: null, assignee_id: A.id });
    expect(out.due_date).toBe(c.due_date);
  });

  it('editing a fixed chore re-anchors: due date sets weekday, weekday moves the due date', async () => {
    const c = await create(A, fixed());
    let r = await req(A, 'PATCH', `/api/chores/${c.id}`, { due_date: '2030-01-05' });
    let out = ((await r.json()) as { chore: Chore }).chore;
    expect(out).toMatchObject({ due_date: '2030-01-05', weekday: 6 });
    r = await req(A, 'PATCH', `/api/chores/${c.id}`, { weekday: 2 });
    out = ((await r.json()) as { chore: Chore }).chore;
    expect(weekdayOf(out.due_date)).toBe(2);
    expect(out.due_date >= today()).toBe(true);
  });

  it('switching schedule type recomputes the due date', async () => {
    const c = await create(A, floating());
    const r = await req(A, 'PATCH', `/api/chores/${c.id}`, { schedule_type: 'fixed', weekday: 5 });
    const out = ((await r.json()) as { chore: Chore }).chore;
    expect(weekdayOf(out.due_date)).toBe(5);
    expect(out.interval_unit).toBe('week');
  });

  it('category delete clears it from chores; duplicate names conflict', async () => {
    const cr = await req(A, 'POST', '/api/categories', { name: 'Yard' });
    const { category } = (await cr.json()) as { category: { id: number } };
    expect((await req(A, 'POST', '/api/categories', { name: 'yard' })).status).toBe(409);
    const c = await create(A, floating({ category_id: category.id }));
    expect((await req(A, 'DELETE', `/api/categories/${category.id}`)).status).toBe(200);
    const d = (await (await req(A, 'GET', `/api/chores/${c.id}`)).json()) as { chore: Chore };
    expect(d.chore.category_id).toBeNull();
  });
});

describe('complete', () => {
  it('floating: advances to today + interval and logs who/when', async () => {
    const c = await create(A, floating({ due_date: addDays(today(), -3) }));
    const res = await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { chore: Chore; completion: { id: number; due_date_before: string } };
    expect(out.chore.due_date).toBe(addDays(today(), 7));
    expect(out.chore.last_done_by).toBe('Alex');
    expect(out.completion.due_date_before).toBe(c.due_date);
    const d = (await (await req(B, 'GET', `/api/chores/${c.id}`)).json()) as {
      history: { user_name: string }[];
    };
    expect(d.history.map((h) => h.user_name)).toEqual(['Alex']);
  });

  it('fixed: steps from the due date and keeps the weekday', async () => {
    const c = await create(A, fixed());
    const out = (await (await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date })).json()) as {
      chore: Chore;
    };
    expect(out.chore.due_date).toBe(addDays(c.due_date, 7));
  });

  it('fixed N=2 late completion skips to the next step after today', async () => {
    const due = addDays(today(), -15);
    const c = await create(A, fixed({ interval_n: 2, due_date: due }));
    const out = (await (await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: due })).json()) as {
      chore: Chore;
    };
    expect(out.chore.due_date).toBe(addDays(due, 28)); // 15 days late: 14 not enough, 28 is > today
  });

  it('stale due date: 409 with current state, nothing written', async () => {
    const c = await create(A, floating());
    const r = await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: '2020-01-01' });
    expect(r.status).toBe(409);
    expect(((await r.json()) as ConflictBody).chore.due_date).toBe(c.due_date);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('double submit by the same user is a 409 no-op', async () => {
    const c = await create(A, floating());
    expect((await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date })).status).toBe(200);
    const r = await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date });
    expect(r.status).toBe(409);
    expect(((await r.json()) as ConflictBody).completed_by).toBe('Alex');
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it.each([['floating'], ['fixed']])('%s: truly concurrent completions yield exactly one row', async (kind) => {
    const c = await create(A, kind === 'floating' ? floating() : fixed());
    const rs = await Promise.all([
      req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date }),
      req(B, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date }),
      req(B, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('loser names the winner; after refresh the loser can complete the new due date', async () => {
    const c = await create(A, fixed());
    await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date });
    const lost = await req(B, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date });
    const body = (await lost.json()) as ConflictBody;
    expect(lost.status).toBe(409);
    expect(body.completed_by).toBe('Alex');
    const again = await req(B, 'POST', `/api/chores/${c.id}/complete`, { due_date: body.chore.due_date });
    expect(again.status).toBe(200);
  });

  it('archived chores cannot be completed; bad input is 400', async () => {
    const c = await create(A, floating());
    expect((await req(A, 'POST', `/api/chores/${c.id}/complete`, {})).status).toBe(400);
    await req(A, 'POST', `/api/chores/${c.id}/archive`);
    expect((await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date })).status).toBe(404);
  });
});

describe('undo', () => {
  async function complete(who: Who, c: { id: number }, due: string) {
    const r = await req(who, 'POST', `/api/chores/${c.id}/complete`, { due_date: due });
    return (await r.json()) as { chore: Chore; completion: { id: number } };
  }

  it('restores the due date and removes the row; the other user may undo', async () => {
    const c = await create(A, fixed());
    const done = await complete(A, c, c.due_date);
    const r = await req(B, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { chore: Chore }).chore.due_date).toBe(c.due_date);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('only the latest completion can be undone', async () => {
    const c = await create(A, fixed());
    const first = await complete(A, c, c.due_date);
    const second = await complete(B, c, first.chore.due_date);
    expect((await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: first.completion.id })).status).toBe(409);
    expect((await req(B, 'POST', `/api/chores/${c.id}/undo`, { completion_id: second.completion.id })).status).toBe(200);
  });

  it('editing the due date makes the undo stale', async () => {
    const c = await create(A, floating());
    const done = await complete(A, c, c.due_date);
    await req(B, 'PATCH', `/api/chores/${c.id}`, { due_date: addDays(today(), 30) });
    const r = await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id });
    expect(r.status).toBe(409);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('double undo is a 409; unknown completion is 409; unknown chore is 404', async () => {
    const c = await create(A, floating());
    const done = await complete(A, c, c.due_date);
    expect((await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id })).status).toBe(200);
    expect((await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id })).status).toBe(409);
    expect((await req(A, 'POST', `/api/chores/9999/undo`, { completion_id: 1 })).status).toBe(404);
  });
});

describe('review fixes', () => {
  it('undo on an archived chore is a 404 and changes nothing', async () => {
    const c = await create(A, floating());
    const done = (await (await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date })).json()) as {
      completion: { id: number };
    };
    await req(B, 'POST', `/api/chores/${c.id}/archive`);
    expect((await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id })).status).toBe(404);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('a floating chore never stores a weekday', async () => {
    const c = await create(A, floating({ weekday: 3 }));
    expect(c.weekday).toBeNull();
  });

  it('rejects dates that would leave the four-digit year range', async () => {
    expect((await req(A, 'POST', '/api/chores', fixed({ due_date: '9999-12-31' }))).status).toBe(201);
    const c = await create(A, fixed({ due_date: '9999-12-30' }));
    const r = await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date });
    expect(r.status).toBe(400);
    const n = await E.DB.prepare('SELECT COUNT(*) AS n FROM chore_completions').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('undo is rejected after a weekday edit even if the due date coincides', async () => {
    const c = await create(A, fixed({ due_date: '2030-01-07' })); // Monday
    const done = (await (await req(A, 'POST', `/api/chores/${c.id}/complete`, { due_date: c.due_date })).json()) as {
      chore: Chore;
      completion: { id: number };
    };
    expect(done.chore.due_date).toBe('2030-01-14');
    // Re-anchor onto the very date the completion left behind, which changes the weekday.
    await req(B, 'PATCH', `/api/chores/${c.id}`, { due_date: '2030-01-16', weekday: 3 });
    await E.DB.prepare('UPDATE chores SET due_date = ? WHERE id = ?').bind('2030-01-14', c.id).run();
    const r = await req(A, 'POST', `/api/chores/${c.id}/undo`, { completion_id: done.completion.id });
    expect(r.status).toBe(409);
  });

  it('a chore that vanished mid-request yields 404, not a null 409', async () => {
    const r = await req(A, 'POST', '/api/chores/999999/undo', { completion_id: 1 });
    expect(r.status).toBe(404);
  });
});
