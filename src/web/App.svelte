<script lang="ts">
  import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
  import { api, OfflineError, type Me } from './api';
  import Chores from './Chores.svelte';
  import { setHouseholdTz } from './format';

  type View = 'loading' | 'login' | 'enroll' | 'me';

  let view = $state<View>('loading');
  let me = $state<Me | null>(null);
  let error = $state('');
  let busy = $state(false);
  let offline = $state(!navigator.onLine);
  let enrollName = $state('');

  const enrollToken = new URLSearchParams(location.search).get('token');
  const isEnrollPath = location.pathname === '/enroll';

  // iPhone Safari, not yet installed: nudge toward Add to Home Screen.
  const ua = navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/.test(ua);
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  const showInstallHint = isIos && !standalone;

  function describe(e: unknown): string {
    if (e instanceof OfflineError) return 'You are offline. Nothing was saved.';
    if (e instanceof Error && e.name === 'NotAllowedError') return 'Cancelled.';
    return e instanceof Error ? e.message : 'Something went wrong.';
  }

  async function loadMe() {
    try {
      const { status, data } = await api<Me>('/api/me');
      if (status === 200) {
        error = '';
        me = data;
        setHouseholdTz(data.householdTz);
        view = 'me';
      } else {
        view = isEnrollPath && enrollToken ? 'enroll' : 'login';
      }
    } catch (e) {
      error = describe(e);
      // A network failure says nothing about the session. If we already know who is signed
      // in, stay put; only fall back to login when we never got an answer.
      if (view !== 'me') view = isEnrollPath && enrollToken ? 'enroll' : 'login';
    }
  }

  async function enroll() {
    busy = true;
    error = '';
    try {
      const opts = await api<{ options: never; name: string; error?: string }>(
        '/api/auth/enroll/options',
        { token: enrollToken },
      );
      if (opts.status !== 200) throw new Error(opts.data.error ?? 'Invalid or expired link.');
      enrollName = opts.data.name;
      const response = await startRegistration({ optionsJSON: opts.data.options });
      const done = await api<{ error?: string }>('/api/auth/enroll/verify', {
        token: enrollToken,
        response,
      });
      if (done.status !== 200) throw new Error(done.data.error ?? 'Could not save passkey.');
      history.replaceState(null, '', '/');
      await loadMe();
    } catch (e) {
      error = describe(e);
    } finally {
      busy = false;
    }
  }

  async function login() {
    busy = true;
    error = '';
    try {
      const opts = await api<{ options: never; error?: string }>('/api/auth/login/options', {});
      if (opts.status !== 200) throw new Error('Could not start login.');
      const response = await startAuthentication({ optionsJSON: opts.data.options });
      const done = await api<{ error?: string }>('/api/auth/login/verify', { response });
      if (done.status !== 200) throw new Error('Login failed. Is this phone enrolled?');
      await loadMe();
    } catch (e) {
      error = describe(e);
    } finally {
      busy = false;
    }
  }

  async function logout() {
    busy = true;
    error = '';
    try {
      const { status } = await api('/api/auth/logout', {});
      if (status !== 200) throw new Error('Could not sign out. Try again.');
      // Only leave the signed-in view once the server has ended the session.
      me = null;
      view = 'login';
    } catch (e) {
      error = describe(e);
    } finally {
      busy = false;
    }
  }

  $effect(() => {
    const on = () => (offline = false);
    const off = () => (offline = true);
    const refocus = () => {
      if (document.visibilityState === 'visible' && view === 'me') void loadMe();
    };
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    document.addEventListener('visibilitychange', refocus);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      document.removeEventListener('visibilitychange', refocus);
    };
  });

  void loadMe();
</script>

{#if offline}
  <div class="banner" role="status">Offline. Changes are not saved.</div>
{/if}

<h1>Home Upkeep</h1>

{#if view === 'loading'}
  <p class="muted">Loading…</p>
{:else if view === 'enroll'}
  <div class="card">
    <p>Set up this phone with a passkey. You will use Face ID to sign in.</p>
    <button class="primary" onclick={enroll} disabled={busy || offline}>
      {busy ? 'Working…' : 'Create passkey'}
    </button>
  </div>
{:else if view === 'login'}
  <div class="card">
    <p>Sign in with your passkey.</p>
    <button class="primary" onclick={login} disabled={busy || offline}>
      {busy ? 'Working…' : 'Sign in'}
    </button>
  </div>
{:else if view === 'me' && me}
  <p class="muted who">
    Signed in as <strong>{me.user.name}</strong> · {me.householdTz}
    <button class="link" onclick={logout} disabled={busy}>Sign out</button>
  </p>
  <Chores
    meId={me.user.id}
    {offline}
    onunauth={() => {
      me = null;
      view = 'login';
    }}
  />
{/if}

{#if showInstallHint && view !== 'loading'}
  <div class="card muted">
    On iPhone, tap the Share button in Safari, then <strong>Add to Home Screen</strong>, and open
    the app from there.
  </div>
{/if}

{#if error}
  <p class="error" role="alert">{error}</p>
{/if}
