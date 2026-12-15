<script lang="ts">
  import { bucketChores } from '../shared/recurrence';
  import type { Chore, ChoreList, CompleteResult, ConflictBody } from '../shared/types';
  import { api, OfflineError } from './api';
  import Categories from './Categories.svelte';
  import ChoreDetail from './ChoreDetail.svelte';
  import ChoreForm from './ChoreForm.svelte';
  import { describeSchedule, fmtDate } from './format';

  let { meId, offline, onunauth }: { meId: number; offline: boolean; onunauth: () => void } = $props();

  let data = $state<ChoreList | null>(null);
  let screen = $state<'list' | 'new' | 'categories' | { detail: number }>('list');
  let catFilter = $state('');
  let mine = $state(false);
  let error = $state('');
  let refreshing = $state(false);
  let busyIds = $state<number[]>([]);
  let toast = $state<{ text: string; undo?: () => void } | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function say(text: string, undo?: () => void) {
    clearTimeout(toastTimer);
    toast = { text, undo };
    toastTimer = setTimeout(() => (toast = null), 8000);
  }

  // Responses can arrive out of order (open + refocus + a tap during a fetch); only the
  // newest request may update the list.
  let refreshSeq = 0;
  let applied = 0;
  let inFlight = 0;

  async function refresh() {
    const seq = ++refreshSeq;
    inFlight++;
    refreshing = true;
    try {
      const { status, data: d } = await api<ChoreList>('/api/chores');
      if (status === 401) return onunauth();
      if (status === 200 && seq > applied) {
        applied = seq;
        data = d;
        error = '';
      } else if (status !== 200 && seq === refreshSeq) {
        error = 'Could not refresh.';
      }
    } catch (e) {
      if (seq === refreshSeq)
        error = e instanceof OfflineError ? 'You are offline. Showing the last loaded list.' : 'Could not refresh.';
    } finally {
      refreshing = --inFlight > 0;
    }
  }
  void refresh();

  // Refetch on open/refocus.
  $effect(() => {
    const onVis = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  });

  // Pull to refresh.
  let startY: number | null = null;
  let pull = $state(0);
  const ts = (e: TouchEvent) => (startY = window.scrollY <= 0 ? e.touches[0]!.clientY : null);
  const tm = (e: TouchEvent) => {
    if (startY !== null) pull = Math.max(0, Math.min(100, e.touches[0]!.clientY - startY));
  };
  const te = () => {
    if (pull > 70) void refresh();
    pull = 0;
    startY = null;
  };

  const visible = $derived.by(() => {
    if (!data) return null;
    const items = data.chores.filter(
      (c) =>
        (!catFilter || String(c.category_id) === catFilter) &&
        (!mine || c.assignee_id === meId || c.assignee_id === null),
    );
    return bucketChores(items, data.today);
  });

  const catName = (c: Chore) => data?.categories.find((x) => x.id === c.category_id)?.name;
  const assigneeName = (c: Chore) => data?.users.find((x) => x.id === c.assignee_id)?.name;

  function replace(chore: Chore) {
    // A completion result is newer than any refresh already in flight.
    applied = refreshSeq;
    if (data) data = { ...data, chores: data.chores.map((c) => (c.id === chore.id ? chore : c)) };
  }

  async function complete(c: Chore) {
    busyIds = [...busyIds, c.id];
    try {
      const { status, data: d } = await api<CompleteResult & ConflictBody>(`/api/chores/${c.id}/complete`, {
        due_date: c.due_date,
      });
      if (status === 401) return onunauth();
      if (status === 200) {
        replace(d.chore);
        say(`Done: ${c.title}`, () => undo(d.chore.id, d.completion.id));
      } else if (status === 409) {
        replace(d.chore);
        say(d.completed_by ? `Already done by ${d.completed_by}` : 'Changed, please review');
      } else {
        say('Could not complete. Try again.');
      }
    } catch (e) {
      say(e instanceof OfflineError ? 'Offline. Nothing was saved.' : 'Could not complete.');
    } finally {
      busyIds = busyIds.filter((i) => i !== c.id);
    }
  }

  async function undo(choreId: number, completionId: number) {
    toast = null;
    try {
      const { status, data: d } = await api<{ chore: Chore }>(`/api/chores/${choreId}/undo`, {
        completion_id: completionId,
      });
      if (status === 401) return onunauth();
      if (status === 200) replace(d.chore);
      else {
        say("Can't undo: it has changed since.");
        await refresh();
      }
    } catch (e) {
      say(e instanceof OfflineError ? 'Offline. Nothing was saved.' : 'Could not undo.');
    }
  }

  const sections = [
    ['overdue', 'Overdue'],
    ['today', 'Due today'],
    ['upcoming', 'Upcoming'],
  ] as const;
</script>

{#if screen === 'new' && data}
  <h2>New chore</h2>
  <ChoreForm
    categories={data.categories}
    users={data.users}
    {onunauth}
    oncancel={() => (screen = 'list')}
    onsaved={() => {
      screen = 'list';
      void refresh();
    }}
  />
{:else if typeof screen === 'object' && data}
  <ChoreDetail
    id={screen.detail}
    categories={data.categories}
    users={data.users}
    {onunauth}
    onclose={() => {
      screen = 'list';
      void refresh();
    }}
  />
{:else if screen === 'categories' && data}
  <button class="back" onclick={() => (screen = 'list')}>← Back</button>
  <Categories categories={data.categories} onchanged={refresh} />
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div ontouchstart={ts} ontouchmove={tm} ontouchend={te}>
    {#if pull > 0 || refreshing}
      <p class="muted center" role="status">{refreshing || pull > 70 ? 'Refreshing…' : 'Pull to refresh'}</p>
    {/if}

    <div class="row filters">
      <select aria-label="Category" bind:value={catFilter}>
        <option value="">All categories</option>
        {#each data?.categories ?? [] as c (c.id)}<option value={c.id.toString()}>{c.name}</option>{/each}
      </select>
      <select aria-label="Assignee" value={mine ? 'mine' : 'all'} onchange={(e) => (mine = e.currentTarget.value === 'mine')}>
        <option value="all">Everyone's</option>
        <option value="mine">Mine + unassigned</option>
      </select>
    </div>

    {#if error}<p class="error" role="alert">{error}</p>{/if}

    {#if !visible}
      <p class="muted">Loading…</p>
    {:else}
      {#each sections as [key, label] (key)}
        {#if visible[key].length > 0}
          <h2 class:overdue={key === 'overdue'}>{label}</h2>
          <ul class="plain">
            {#each visible[key] as c (c.id)}
              <li class="chore card">
                <button class="check" aria-label={`Complete ${c.title}`} disabled={offline || busyIds.includes(c.id)} onclick={() => complete(c)}>✓</button>
                <button class="body" onclick={() => (screen = { detail: c.id })}>
                  <span class="title">{c.title}</span>
                  <span class="muted small">
                    {fmtDate(c.due_date)} · {describeSchedule(c)}{catName(c) ? ` · ${catName(c)}` : ''}{assigneeName(c) ? ` · ${assigneeName(c)}` : ''}
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      {/each}
      {#if data && data.chores.length === 0}
        <p class="muted">No chores yet. Add your first one.</p>
      {:else if visible.overdue.length + visible.today.length + visible.upcoming.length === 0}
        <p class="muted">Nothing matches these filters.</p>
      {/if}
    {/if}

    <button class="primary" onclick={() => (screen = 'new')} disabled={!data || offline}>Add chore</button>
    <button onclick={() => (screen = 'categories')} disabled={!data}>Manage categories</button>
  </div>
{/if}

{#if toast}
  <div class="toast" role="status">
    <span>{toast.text}</span>
    {#if toast.undo}<button class="small" onclick={toast.undo}>Undo</button>{/if}
  </div>
{/if}
