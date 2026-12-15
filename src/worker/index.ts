import { Hono } from 'hono';
import { auth } from './auth';
import { categories } from './categories';
import { chores } from './chores';
import type { AppEnv } from './env';
import { requireSameOrigin, requireSession } from './session';

export const app = new Hono<AppEnv>();

app.use('/api/*', requireSameOrigin);

// Public: enrollment and login. Everything registered after this point needs a session.
app.route('/api/auth', auth);
app.use('/api/*', requireSession);

app.get('/api/me', (c) =>
  c.json({ user: c.get('user'), householdTz: c.env.HOUSEHOLD_TZ }),
);

app.route('/api/categories', categories);
app.route('/api/chores', chores);

app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

export default app;
