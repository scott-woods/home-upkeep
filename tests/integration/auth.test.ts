import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/worker/index';
import { nowIso, randomToken, sha256Hex } from '../../src/worker/crypto';

const E = env as unknown as import('../../src/worker/env').Env;

function call(path: string, init?: RequestInit) {
  return app.request(path, init, E);
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return call(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function makeUser(name: string) {
  const res = await E.DB.prepare('INSERT INTO users (name) VALUES (?)').bind(name).run();
  return Number(res.meta.last_row_id);
}

async function makeToken(userId: number, opts: { expiresInMs?: number; used?: boolean } = {}) {
  const token = randomToken();
  await E.DB.prepare(
    'INSERT INTO enrollment_tokens (token_hash, user_id, expires_at, used_at) VALUES (?, ?, ?, ?)',
  )
    .bind(
      await sha256Hex(token),
      userId,
      nowIso(opts.expiresInMs ?? 60_000),
      opts.used ? nowIso() : null,
    )
    .run();
  return token;
}

beforeEach(async () => {
  await E.DB.batch([
    E.DB.prepare('DELETE FROM sessions'),
    E.DB.prepare('DELETE FROM auth_challenges'),
    E.DB.prepare('DELETE FROM enrollment_tokens'),
    E.DB.prepare('DELETE FROM passkeys'),
    E.DB.prepare('DELETE FROM users'),
  ]);
});

describe('auth guard', () => {
  it('returns 401 for /api/me without a session', async () => {
    const res = await call('/api/me');
    expect(res.status).toBe(401);
  });

  it('returns 401 for unknown /api routes without a session', async () => {
    expect((await call('/api/chores')).status).toBe(401);
    expect((await post('/api/anything', {})).status).toBe(401);
  });

  it('rejects a garbage session cookie', async () => {
    const res = await call('/api/me', { headers: { cookie: 'session=not-a-real-token' } });
    expect(res.status).toBe(401);
  });

  it('accepts a valid session and rejects an expired one', async () => {
    const userId = await makeUser('Sam');
    const good = randomToken();
    const stale = randomToken();
    await E.DB.batch([
      E.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
        await sha256Hex(good),
        userId,
        nowIso(60_000),
      ),
      E.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
        await sha256Hex(stale),
        userId,
        nowIso(-60_000),
      ),
    ]);

    const ok = await call('/api/me', { headers: { cookie: `session=${good}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      user: { id: userId, name: 'Sam' },
      householdTz: 'America/New_York',
    });

    const expired = await call('/api/me', { headers: { cookie: `session=${stale}` } });
    expect(expired.status).toBe(401);
  });

  it('rejects state-changing requests from a foreign origin', async () => {
    const res = await post('/api/auth/logout', {}, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('logout deletes the session', async () => {
    const userId = await makeUser('Sam');
    const token = randomToken();
    await E.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    )
      .bind(await sha256Hex(token), userId, nowIso(60_000))
      .run();

    await post('/api/auth/logout', {}, { cookie: `session=${token}` });
    const res = await call('/api/me', { headers: { cookie: `session=${token}` } });
    expect(res.status).toBe(401);
  });
});

describe('enrollment tokens', () => {
  it('issues registration options for a valid token', async () => {
    const userId = await makeUser('Sam');
    const token = await makeToken(userId);
    const res = await post('/api/auth/enroll/options', { token });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { options: { challenge: string; rp: { id: string } } };
    expect(body.options.challenge).toBeTruthy();
    expect(body.options.rp.id).toBe('localhost');
  });

  it('rejects an expired token', async () => {
    const userId = await makeUser('Sam');
    const token = await makeToken(userId, { expiresInMs: -1000 });
    expect((await post('/api/auth/enroll/options', { token })).status).toBe(400);
  });

  it('rejects an already-used token', async () => {
    const userId = await makeUser('Sam');
    const token = await makeToken(userId, { used: true });
    expect((await post('/api/auth/enroll/options', { token })).status).toBe(400);
  });

  it('rejects an unknown or malformed token', async () => {
    expect((await post('/api/auth/enroll/options', { token: randomToken() })).status).toBe(400);
    expect((await post('/api/auth/enroll/options', { token: 'x' })).status).toBe(400);
    expect((await post('/api/auth/enroll/options', {})).status).toBe(400);
  });

  it('stores only a hash of the token', async () => {
    const userId = await makeUser('Sam');
    const token = await makeToken(userId);
    const rows = await E.DB.prepare('SELECT token_hash FROM enrollment_tokens').all<{
      token_hash: string;
    }>();
    expect(rows.results.map((r) => r.token_hash)).not.toContain(token);
  });

  it('verify fails without a prior challenge, so a token alone cannot enroll', async () => {
    const userId = await makeUser('Sam');
    const token = await makeToken(userId);
    const res = await post('/api/auth/enroll/verify', { token, response: {} });
    expect(res.status).toBe(400);
    const used = await E.DB.prepare('SELECT used_at FROM enrollment_tokens').first<{
      used_at: string | null;
    }>();
    expect(used?.used_at).toBeNull();
  });

  it("a challenge issued for one user's token cannot be used with another's", async () => {
    const a = await makeUser('Sam');
    const b = await makeUser('Alex');
    const tokenA = await makeToken(a);
    const tokenB = await makeToken(b);

    const opts = await post('/api/auth/enroll/options', { token: tokenA });
    const challengeCookie = /challenge=([^;]+)/.exec(opts.headers.get('set-cookie') ?? '')?.[1];
    expect(challengeCookie).toBeTruthy();

    const res = await post(
      '/api/auth/enroll/verify',
      { token: tokenB, response: {} },
      { cookie: `challenge=${challengeCookie}` },
    );
    expect(res.status).toBe(400);
  });
});

describe('users', () => {
  it('treats names case-insensitively, so "sam" cannot duplicate "Sam"', async () => {
    await makeUser('Sam');
    await expect(makeUser('sam')).rejects.toThrow();
    const found = await E.DB.prepare('SELECT name FROM users WHERE name = ? COLLATE NOCASE')
      .bind('SAM')
      .first<{ name: string }>();
    expect(found?.name).toBe('Sam');
  });
});

describe('expired row cleanup', () => {
  it('sweeps expired challenges when a new one is issued', async () => {
    await E.DB.prepare(
      'INSERT INTO auth_challenges (id, challenge, expires_at) VALUES (?, ?, ?)',
    )
      .bind('old', 'x', nowIso(-1000))
      .run();
    await post('/api/auth/login/options', {});
    const rows = await E.DB.prepare('SELECT id FROM auth_challenges').all<{ id: string }>();
    expect(rows.results.map((r) => r.id)).not.toContain('old');
    expect(rows.results).toHaveLength(1);
  });

  it('sweeps expired sessions when a new one is created', async () => {
    const userId = await makeUser('Sam');
    await E.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    )
      .bind('stale-hash', userId, nowIso(-1000))
      .run();
    // A real login needs a WebAuthn assertion, so call createSession through a tiny route.
    const { createSession } = await import('../../src/worker/session');
    const { Hono } = await import('hono');
    const tmp = new Hono<import('../../src/worker/env').AppEnv>();
    tmp.get('/', async (c) => {
      await createSession(c, userId);
      return c.text('ok');
    });
    await tmp.request('/', {}, E);
    const rows = await E.DB.prepare('SELECT token_hash FROM sessions').all<{ token_hash: string }>();
    expect(rows.results.map((r) => r.token_hash)).not.toContain('stale-hash');
    expect(rows.results).toHaveLength(1);
  });
});

describe('login', () => {
  it('issues authentication options without a session', async () => {
    const res = await post('/api/auth/login/options', {});
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('challenge=');
  });

  it('login verify fails without a challenge', async () => {
    const res = await post('/api/auth/login/verify', { response: { id: 'abc' } });
    expect(res.status).toBe(400);
  });
});
