import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { nowIso, randomToken, sha256Hex } from './crypto';
import type { AppEnv } from './env';
import { createSession, destroySession } from './session';

const CHALLENGE_COOKIE = 'challenge';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RP_NAME = 'Home Upkeep';

export const auth = new Hono<AppEnv>();

// ---- helpers ---------------------------------------------------------------

async function lookupToken(c: Context<AppEnv>, token: unknown) {
  if (typeof token !== 'string' || token.length < 20) return null;
  return c.env.DB.prepare(
    `SELECT u.id AS user_id, u.name, t.token_hash
     FROM enrollment_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at > ?`,
  )
    .bind(await sha256Hex(token), nowIso())
    .first<{ user_id: number; name: string; token_hash: string }>();
}

async function saveChallenge(c: Context<AppEnv>, challenge: string, userId: number | null) {
  const id = randomToken(16);
  // login/options is unauthenticated, so sweep expired rows on every write to keep the table bounded.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM auth_challenges WHERE expires_at <= ?').bind(nowIso()),
    c.env.DB.prepare(
      'INSERT INTO auth_challenges (id, challenge, user_id, expires_at) VALUES (?, ?, ?, ?)',
    ).bind(id, challenge, userId, nowIso(CHALLENGE_TTL_MS)),
  ]);
  setCookie(c, CHALLENGE_COOKIE, id, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/api/auth',
    maxAge: CHALLENGE_TTL_MS / 1000,
  });
}

/** Single use: the row is deleted as it is read, so a challenge can never be replayed. */
async function consumeChallenge(c: Context<AppEnv>) {
  const id = getCookie(c, CHALLENGE_COOKIE);
  deleteCookie(c, CHALLENGE_COOKIE, { path: '/api/auth' });
  if (!id) return null;
  const row = await c.env.DB.prepare(
    'DELETE FROM auth_challenges WHERE id = ? RETURNING challenge, user_id, expires_at',
  )
    .bind(id)
    .first<{ challenge: string; user_id: number | null; expires_at: string }>();
  if (!row || row.expires_at <= nowIso()) return null;
  return row;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fromDbBlob(v: unknown): Uint8Array<ArrayBuffer> {
  return v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v as number[]);
}

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---- enrollment ------------------------------------------------------------

auth.post('/enroll/options', async (c) => {
  const { token } = await readJson(c);
  const t = await lookupToken(c, token);
  if (!t) return c.json({ error: 'invalid or expired link' }, 400);

  const existing = await c.env.DB.prepare(
    'SELECT credential_id, transports FROM passkeys WHERE user_id = ?',
  )
    .bind(t.user_id)
    .all<{ credential_id: string; transports: string | null }>();

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: c.env.RP_ID,
    userName: t.name,
    userID: new TextEncoder().encode(String(t.user_id)),
    attestationType: 'none',
    excludeCredentials: existing.results.map((p) => ({
      id: p.credential_id,
      transports: p.transports
        ? (JSON.parse(p.transports) as AuthenticatorTransport[])
        : undefined,
    })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  await saveChallenge(c, options.challenge, t.user_id);
  return c.json({ options, name: t.name });
});

auth.post('/enroll/verify', async (c) => {
  const body = await readJson(c);
  const t = await lookupToken(c, body.token);
  const ch = await consumeChallenge(c);
  if (!t || !ch || ch.user_id !== t.user_id) {
    return c.json({ error: 'invalid or expired link' }, 400);
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response as RegistrationResponseJSON,
      expectedChallenge: ch.challenge,
      expectedOrigin: c.env.ORIGIN,
      expectedRPID: c.env.RP_ID,
    });
  } catch {
    return c.json({ error: 'passkey verification failed' }, 400);
  }
  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: 'passkey verification failed' }, 400);
  }

  // Claim the token atomically. If another request used it first, changes === 0.
  const claim = await c.env.DB.prepare(
    `UPDATE enrollment_tokens SET used_at = ?
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
  )
    .bind(nowIso(), t.token_hash, nowIso())
    .run();
  if (claim.meta.changes !== 1) return c.json({ error: 'invalid or expired link' }, 400);

  const { credential } = verification.registrationInfo;
  try {
    await c.env.DB.prepare(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        t.user_id,
        credential.id,
        toArrayBuffer(credential.publicKey),
        credential.counter,
        credential.transports ? JSON.stringify(credential.transports) : null,
      )
      .run();
  } catch {
    // Give the link back so the user can retry instead of needing a new one.
    await c.env.DB.prepare('UPDATE enrollment_tokens SET used_at = NULL WHERE token_hash = ?')
      .bind(t.token_hash)
      .run();
    return c.json({ error: 'could not save passkey' }, 400);
  }

  await createSession(c, t.user_id);
  return c.json({ ok: true, user: { id: t.user_id, name: t.name } });
});

// ---- login -----------------------------------------------------------------

auth.post('/login/options', async (c) => {
  // No allowCredentials: passkeys are discoverable, so the phone offers the right one.
  const options = await generateAuthenticationOptions({
    rpID: c.env.RP_ID,
    userVerification: 'preferred',
  });
  await saveChallenge(c, options.challenge, null);
  return c.json({ options });
});

auth.post('/login/verify', async (c) => {
  const body = await readJson(c);
  const response = body.response as AuthenticationResponseJSON | undefined;
  const ch = await consumeChallenge(c);
  if (!ch || ch.user_id !== null || !response?.id) {
    return c.json({ error: 'login failed' }, 400);
  }

  const row = await c.env.DB.prepare(
    'SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE credential_id = ?',
  )
    .bind(response.id)
    .first<{
      id: number;
      user_id: number;
      public_key: unknown;
      counter: number;
      transports: string | null;
    }>();
  if (!row) return c.json({ error: 'login failed' }, 400);

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: ch.challenge,
      expectedOrigin: c.env.ORIGIN,
      expectedRPID: c.env.RP_ID,
      credential: {
        id: response.id,
        publicKey: fromDbBlob(row.public_key),
        counter: row.counter,
        transports: row.transports
          ? (JSON.parse(row.transports) as AuthenticatorTransport[])
          : undefined,
      },
    });
  } catch {
    return c.json({ error: 'login failed' }, 400);
  }
  if (!verification.verified) return c.json({ error: 'login failed' }, 400);

  await c.env.DB.prepare('UPDATE passkeys SET counter = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, row.id)
    .run();

  await createSession(c, row.user_id);
  const user = await c.env.DB.prepare('SELECT id, name FROM users WHERE id = ?')
    .bind(row.user_id)
    .first<{ id: number; name: string }>();
  return c.json({ ok: true, user });
});

auth.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});
