import { Hono, type Context } from 'hono';
import {
  firstDue,
  isSupportedDate,
  isValidDate,
  nextDue,
  nextMatchingWeekday,
  weekdayOf,
  type IntervalUnit,
  type Schedule,
  type ScheduleType,
} from '../shared/recurrence';
import type { Chore, ChoreDetail, ChoreList, Completion, ConflictBody } from '../shared/types';
import { todayInTz } from './dates';
import type { AppEnv } from './env';

export const chores = new Hono<AppEnv>();

const UNITS: IntervalUnit[] = ['day', 'week', 'month', 'year'];
const TYPES: ScheduleType[] = ['floating', 'fixed'];

const CHORE_SELECT = `
  SELECT c.id, c.title, c.notes, c.category_id, c.assignee_id, c.schedule_type,
         c.interval_n, c.interval_unit, c.weekday, c.due_date, c.archived,
         (SELECT cc.completed_at FROM chore_completions cc WHERE cc.chore_id = c.id
            ORDER BY cc.id DESC LIMIT 1) AS last_done_at,
         (SELECT u.name FROM chore_completions cc JOIN users u ON u.id = cc.user_id
            WHERE cc.chore_id = c.id ORDER BY cc.id DESC LIMIT 1) AS last_done_by
  FROM chores c`;

type Row = Omit<Chore, 'archived'> & { archived: number };
const toChore = (r: Row): Chore => ({ ...r, archived: r.archived === 1 });

async function loadChore(db: D1Database, id: number): Promise<Chore | null> {
  const r = await db.prepare(`${CHORE_SELECT} WHERE c.id = ?`).bind(id).first<Row>();
  return r ? toChore(r) : null;
}

async function loadHistory(db: D1Database, id: number, limit = 20): Promise<Completion[]> {
  const { results } = await db
    .prepare(
      `SELECT cc.id, cc.user_id, u.name AS user_name, cc.completed_at,
              cc.due_date_before, cc.due_date_after
       FROM chore_completions cc JOIN users u ON u.id = cc.user_id
       WHERE cc.chore_id = ? ORDER BY cc.id DESC LIMIT ?`,
    )
    .bind(id, limit)
    .all<Completion>();
  return results;
}

const scheduleOf = (c: Chore): Schedule => ({
  schedule_type: c.schedule_type,
  interval_n: c.interval_n,
  interval_unit: c.interval_unit,
  weekday: c.weekday,
});

// ---- validation ---------------------------------------------------------------------------

type Body = Record<string, unknown>;
class Invalid extends Error {}

const has = (b: Body, k: string) => Object.prototype.hasOwnProperty.call(b, k);

function str(b: Body, k: string, max: number, required: boolean): string | undefined {
  if (!has(b, k)) {
    if (required) throw new Invalid(`${k} is required`);
    return undefined;
  }
  const v = b[k];
  if (typeof v !== 'string') throw new Invalid(`${k} must be a string`);
  const t = v.trim();
  if (required && t.length === 0) throw new Invalid(`${k} is required`);
  if (t.length > max) throw new Invalid(`${k} is too long`);
  return t;
}

function int(b: Body, k: string, min: number, max: number): number | undefined {
  if (!has(b, k)) return undefined;
  const v = b[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    throw new Invalid(`${k} must be an integer ${min}-${max}`);
  return v;
}

function nullableId(b: Body, k: string): number | null | undefined {
  if (!has(b, k)) return undefined;
  if (b[k] === null) return null;
  return int(b, k, 1, Number.MAX_SAFE_INTEGER);
}

function date(b: Body, k: string): string | undefined {
  if (!has(b, k)) return undefined;
  const v = b[k];
  if (typeof v !== 'string' || !isValidDate(v)) throw new Invalid(`${k} must be YYYY-MM-DD`);
  return v;
}

function oneOf<T extends string>(b: Body, k: string, allowed: T[]): T | undefined {
  if (!has(b, k)) return undefined;
  if (!allowed.includes(b[k] as T)) throw new Invalid(`${k} must be one of ${allowed.join(', ')}`);
  return b[k] as T;
}

async function readBody(c: { req: { json: () => Promise<unknown> } }): Promise<Body> {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Invalid('JSON object expected');
  return b as Body;
}

async function checkRefs(db: D1Database, categoryId: number | null, assigneeId: number | null) {
  if (categoryId !== null) {
    const r = await db.prepare('SELECT 1 FROM categories WHERE id = ?').bind(categoryId).first();
    if (!r) throw new Invalid('unknown category');
  }
  if (assigneeId !== null) {
    const r = await db.prepare('SELECT 1 FROM users WHERE id = ?').bind(assigneeId).first();
    if (!r) throw new Invalid('unknown assignee');
  }
}

// ---- routes -------------------------------------------------------------------------------

chores.get('/', async (c) => {
  const db = c.env.DB;
  const [cs, cats, users] = await Promise.all([
    db.prepare(`${CHORE_SELECT} WHERE c.archived = 0 ORDER BY c.due_date, c.id`).all<Row>(),
    db.prepare('SELECT id, name FROM categories ORDER BY name COLLATE NOCASE').all(),
    db.prepare('SELECT id, name FROM users ORDER BY id').all(),
  ]);
  const body: ChoreList = {
    today: todayInTz(c.env.HOUSEHOLD_TZ),
    chores: cs.results.map(toChore),
    categories: cats.results as unknown as ChoreList['categories'],
    users: users.results as unknown as ChoreList['users'],
  };
  return c.json(body);
});

chores.get('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'));
  const chore = await loadChore(c.env.DB, id);
  if (!chore) return c.json({ error: 'not found' }, 404);
  const body: ChoreDetail = {
    today: todayInTz(c.env.HOUSEHOLD_TZ),
    chore,
    history: await loadHistory(c.env.DB, id),
  };
  return c.json(body);
});

chores.post('/', async (c) => {
  try {
    const b = await readBody(c);
    const today = todayInTz(c.env.HOUSEHOLD_TZ);
    const title = str(b, 'title', 200, true)!;
    const notes = str(b, 'notes', 2000, false) ?? '';
    const category_id = nullableId(b, 'category_id') ?? null;
    const assignee_id = nullableId(b, 'assignee_id') ?? null;
    const schedule_type = oneOf(b, 'schedule_type', TYPES);
    if (!schedule_type) throw new Invalid('schedule_type is required');
    const interval_n = int(b, 'interval_n', 1, 999) ?? 1;
    let interval_unit = oneOf(b, 'interval_unit', UNITS);
    let weekday: number | null = int(b, 'weekday', 0, 6) ?? null;
    let due_date = date(b, 'due_date');

    if (schedule_type === 'floating') weekday = null;
    if (schedule_type === 'fixed') {
      interval_unit = 'week';
      if (due_date) weekday = weekdayOf(due_date); // a hand-picked date anchors the series
      else if (weekday === null) throw new Invalid('weekday is required for fixed schedules');
    } else if (!interval_unit) {
      throw new Invalid('interval_unit is required');
    }
    const schedule: Schedule = { schedule_type, interval_n, interval_unit: interval_unit!, weekday };
    due_date ??= firstDue(schedule, today);
    if (!isSupportedDate(due_date)) throw new Invalid('due_date out of range');

    await checkRefs(c.env.DB, category_id, assignee_id);
    const row = await c.env.DB.prepare(
      `INSERT INTO chores (title, notes, category_id, assignee_id, schedule_type, interval_n,
                           interval_unit, weekday, due_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
      .bind(title, notes, category_id, assignee_id, schedule_type, interval_n, interval_unit, weekday, due_date)
      .first<{ id: number }>();
    return c.json({ chore: await loadChore(c.env.DB, row!.id) }, 201);
  } catch (e) {
    if (e instanceof Invalid) return c.json({ error: e.message }, 400);
    throw e;
  }
});

chores.patch('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'));
  try {
    const b = await readBody(c);
    const cur = await loadChore(c.env.DB, id);
    if (!cur || cur.archived) return c.json({ error: 'not found' }, 404);
    const today = todayInTz(c.env.HOUSEHOLD_TZ);

    if (has(b, 'title') && typeof b.title === 'string' && b.title.trim() === '')
      throw new Invalid('title is required');
    const title = str(b, 'title', 200, false) ?? cur.title;
    const notes = str(b, 'notes', 2000, false) ?? cur.notes;
    const category_id = nullableId(b, 'category_id') ?? (has(b, 'category_id') ? null : cur.category_id);
    const assignee_id = nullableId(b, 'assignee_id') ?? (has(b, 'assignee_id') ? null : cur.assignee_id);
    const schedule_type = oneOf(b, 'schedule_type', TYPES) ?? cur.schedule_type;
    const interval_n = int(b, 'interval_n', 1, 999) ?? cur.interval_n;
    let interval_unit = oneOf(b, 'interval_unit', UNITS) ?? cur.interval_unit;
    let weekday = has(b, 'weekday') ? (int(b, 'weekday', 0, 6) ?? null) : cur.weekday;
    let due_date = date(b, 'due_date');

    const typeChanged = schedule_type !== cur.schedule_type;
    if (schedule_type === 'fixed') {
      interval_unit = 'week';
      if (due_date) {
        weekday = weekdayOf(due_date); // editing the date by hand re-anchors the series
      } else if (weekday === null) {
        throw new Invalid('weekday is required for fixed schedules');
      } else if (typeChanged || weekday !== cur.weekday) {
        due_date = nextMatchingWeekday(today, weekday); // weekday edit moves the due date
      }
    } else {
      weekday = null;
      if (!due_date && typeChanged) {
        due_date = firstDue({ schedule_type, interval_n, interval_unit, weekday }, today);
      }
    }
    due_date ??= cur.due_date;
    if (!isSupportedDate(due_date)) throw new Invalid('due_date out of range');

    await checkRefs(c.env.DB, category_id, assignee_id);
    await c.env.DB.prepare(
      `UPDATE chores SET title = ?, notes = ?, category_id = ?, assignee_id = ?, schedule_type = ?,
              interval_n = ?, interval_unit = ?, weekday = ?, due_date = ? WHERE id = ?`,
    )
      .bind(title, notes, category_id, assignee_id, schedule_type, interval_n, interval_unit, weekday, due_date, id)
      .run();
    return c.json({ chore: await loadChore(c.env.DB, id) });
  } catch (e) {
    if (e instanceof Invalid) return c.json({ error: e.message }, 400);
    throw e;
  }
});

chores.post('/:id{[0-9]+}/archive', async (c) => {
  const res = await c.env.DB.prepare('UPDATE chores SET archived = 1 WHERE id = ? AND archived = 0')
    .bind(Number(c.req.param('id')))
    .run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
});

async function conflict(db: D1Database, id: number, askedDue: string | null) {
  const chore = await loadChore(db, id);
  if (!chore) return null;
  let completed_by: string | null = null;
  if (askedDue) {
    const r = await db
      .prepare(
        `SELECT u.name FROM chore_completions cc JOIN users u ON u.id = cc.user_id
         WHERE cc.chore_id = ? AND cc.due_date_before = ? ORDER BY cc.id DESC LIMIT 1`,
      )
      .bind(id, askedDue)
      .first<{ name: string }>();
    completed_by = r?.name ?? null;
  }
  const body: ConflictBody = { error: 'conflict', chore, completed_by };
  return body;
}

/** 409 with the chore's current state, or 404 if it no longer exists. */
async function conflictResponse(c: Context<AppEnv>, db: D1Database, id: number, askedDue: string | null) {
  const body = await conflict(db, id, askedDue);
  return body ? c.json(body, 409) : c.json({ error: 'not found' }, 404);
}

chores.post('/:id{[0-9]+}/complete', async (c) => {
  const id = Number(c.req.param('id'));
  const user = c.get('user');
  let asked: string;
  try {
    const b = await readBody(c);
    asked = date(b, 'due_date') ?? (() => { throw new Invalid('due_date is required'); })();
  } catch (e) {
    if (e instanceof Invalid) return c.json({ error: e.message }, 400);
    throw e;
  }
  const db = c.env.DB;
  const chore = await loadChore(db, id);
  if (!chore || chore.archived) return c.json({ error: 'not found' }, 404);

  const stale = () => conflictResponse(c, db, id, asked);
  if (chore.due_date !== asked) return stale();

  const today = todayInTz(c.env.HOUSEHOLD_TZ);
  const next = nextDue(scheduleOf(chore), asked, today);
  if (!isSupportedDate(next)) return c.json({ error: 'next due date out of range' }, 400);
  // One atomic batch. The UPDATE only matches if nothing changed since we read the chore
  // (due date and schedule); the INSERT only runs if the UPDATE matched. Concurrent
  // requests for the same due date therefore produce exactly one completion.
  const [upd, ins] = await db.batch([
    db
      .prepare(
        `UPDATE chores SET due_date = ?1
         WHERE id = ?2 AND archived = 0 AND due_date = ?3 AND schedule_type = ?4
           AND interval_n = ?5 AND interval_unit = ?6 AND weekday IS ?7
           AND NOT EXISTS (SELECT 1 FROM chore_completions
                           WHERE chore_id = ?2 AND due_date_before = ?3
                             AND due_date_after = ?3 AND completed_on = ?8)`,
      )
      .bind(next, id, asked, chore.schedule_type, chore.interval_n, chore.interval_unit, chore.weekday, today),
    db
      .prepare(
        `INSERT INTO chore_completions (chore_id, user_id, due_date_before, due_date_after, completed_on)
         SELECT ?, ?, ?, ?, ? WHERE changes() = 1 RETURNING id`,
      )
      .bind(id, user.id, asked, next, today),
  ]);
  if (!upd!.meta.changes) return stale();

  const completionId = (ins!.results[0] as { id: number }).id;
  const history = await loadHistory(db, id, 1);
  const completion = history.find((h) => h.id === completionId)!;
  return c.json({ chore: await loadChore(db, id), completion });
});

chores.post('/:id{[0-9]+}/undo', async (c) => {
  const id = Number(c.req.param('id'));
  let cid: number;
  try {
    const b = await readBody(c);
    cid = int(b, 'completion_id', 1, Number.MAX_SAFE_INTEGER) ?? (() => { throw new Invalid('completion_id is required'); })();
  } catch (e) {
    if (e instanceof Invalid) return c.json({ error: e.message }, 400);
    throw e;
  }
  const db = c.env.DB;
  const current = await loadChore(db, id);
  if (!current || current.archived) return c.json({ error: 'not found' }, 404);
  const comp = await db
    .prepare('SELECT due_date_before, due_date_after FROM chore_completions WHERE id = ? AND chore_id = ?')
    .bind(cid, id)
    .first<{ due_date_before: string; due_date_after: string }>();
  if (!comp) return conflictResponse(c, db, id, null);
  // The schedule may have been edited since the completion (it isn't stored on the row). A fixed
  // chore's restored date must still fall on its current weekday, or the series would break.
  if (current.schedule_type === 'fixed' && weekdayOf(comp.due_date_before) !== current.weekday)
    return conflictResponse(c, db, id, null);
  // Only the chore's latest completion, only while the due date is still what it left behind,
  // and only if the schedule is still the one we validated against above (guards a concurrent edit).
  const [upd] = await db.batch([
    db
      .prepare(
        `UPDATE chores SET due_date = ?1
         WHERE id = ?2 AND archived = 0 AND due_date = ?3
           AND schedule_type = ?5 AND interval_n = ?6 AND interval_unit = ?7 AND weekday IS ?8
           AND (SELECT MAX(id) FROM chore_completions WHERE chore_id = chores.id) = ?4`,
      )
      .bind(
        comp.due_date_before, id, comp.due_date_after, cid,
        current.schedule_type, current.interval_n, current.interval_unit, current.weekday,
      ),
    db.prepare('DELETE FROM chore_completions WHERE id = ? AND changes() = 1').bind(cid),
  ]);
  if (!upd!.meta.changes) return conflictResponse(c, db, id, null);
  return c.json({ chore: await loadChore(db, id) });
});
