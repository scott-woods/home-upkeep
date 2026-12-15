import { Hono } from 'hono';
import type { AppEnv } from './env';

const isDuplicate = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message ?? e));

export const categories = new Hono<AppEnv>();

async function readName(c: { req: { json: () => Promise<unknown> } }): Promise<string | null> {
  const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
  if (!body || typeof body.name !== 'string') return null;
  const name = body.name.trim();
  return name.length >= 1 && name.length <= 60 ? name : null;
}

categories.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name FROM categories ORDER BY name COLLATE NOCASE',
  ).all();
  return c.json({ categories: results });
});

categories.post('/', async (c) => {
  const name = await readName(c);
  if (!name) return c.json({ error: 'name must be 1-60 characters' }, 400);
  try {
    const row = await c.env.DB.prepare('INSERT INTO categories (name) VALUES (?) RETURNING id, name')
      .bind(name)
      .first();
    return c.json({ category: row }, 201);
  } catch (e) {
    if (isDuplicate(e)) return c.json({ error: 'category already exists' }, 409);
    throw e;
  }
});

categories.patch('/:id{[0-9]+}', async (c) => {
  const name = await readName(c);
  if (!name) return c.json({ error: 'name must be 1-60 characters' }, 400);
  try {
    const row = await c.env.DB.prepare(
      'UPDATE categories SET name = ? WHERE id = ? RETURNING id, name',
    )
      .bind(name, Number(c.req.param('id')))
      .first();
    return row ? c.json({ category: row }) : c.json({ error: 'not found' }, 404);
  } catch (e) {
    if (isDuplicate(e)) return c.json({ error: 'category already exists' }, 409);
    throw e;
  }
});

// Chores using the category fall back to "no category" (ON DELETE SET NULL).
categories.delete('/:id{[0-9]+}', async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM categories WHERE id = ?')
    .bind(Number(c.req.param('id')))
    .run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
});
