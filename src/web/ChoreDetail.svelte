<script lang="ts">
  import type { Category, Chore, ChoreDetail, UserRef } from '../shared/types';
  import { api, OfflineError } from './api';
  import ChoreForm from './ChoreForm.svelte';
  import { describeSchedule, fmtDate, fmtWhen } from './format';

  let {
    id,
    categories,
    users,
    onclose,
    onunauth,
  }: {
    id: number;
    categories: Category[];
    users: UserRef[];
    onclose: () => void;
    onunauth: () => void;
  } = $props();

  let detail = $state<ChoreDetail | null>(null);
  let editing = $state(false);
  let error = $state('');

  async function load() {
    try {
      const { status, data } = await api<ChoreDetail>(`/api/chores/${id}`);
      if (status === 401) return onunauth();
      if (status === 404) return onclose();
      if (status !== 200) throw new Error('Could not load.');
      detail = data;
      error = '';
    } catch (e) {
      error = e instanceof OfflineError ? 'You are offline.' : 'Could not load.';
    }
  }
  void load();

  async function archive() {
    if (!confirm('Archive this chore? It will disappear from the list.')) return;
    try {
      const { status } = await api(`/api/chores/${id}/archive`, {});
      if (status === 401) return onunauth();
      if (status !== 200) throw new Error('Could not archive.');
      onclose();
    } catch (e) {
      error = e instanceof OfflineError ? 'You are offline. Nothing was saved.' : (e as Error).message;
    }
  }

  const catName = (c: Chore) => categories.find((x) => x.id === c.category_id)?.name;
  const who = (c: Chore) => users.find((x) => x.id === c.assignee_id)?.name;
</script>

<button class="back" onclick={onclose}>← Back</button>

{#if error}<p class="error" role="alert">{error}</p>{/if}

{#if detail}
  {@const c = detail.chore}
  {#if editing}
    <ChoreForm
      chore={c}
      {categories}
      {users}
      {onunauth}
      oncancel={() => (editing = false)}
      onsaved={() => {
        editing = false;
        void load();
      }}
    />
  {:else}
    <h2>{c.title}</h2>
    <div class="card">
      <p><strong>{describeSchedule(c)}</strong></p>
      <p>Next due {fmtDate(c.due_date)}</p>
      <p class="muted">
        {catName(c) ?? 'No category'} · {who(c) ?? 'Unassigned'}
      </p>
      {#if c.notes}<p class="notes">{c.notes}</p>{/if}
    </div>
    <button onclick={() => (editing = true)}>Edit</button>

    <h3>History</h3>
    {#if detail.history.length === 0}
      <p class="muted">Never done yet.</p>
    {:else}
      <p>Last done {fmtWhen(detail.history[0]!.completed_at)} by {detail.history[0]!.user_name}</p>
      <ul class="history">
        {#each detail.history as h (h.id)}
          <li>{fmtWhen(h.completed_at)} · {h.user_name} <span class="muted">(was due {fmtDate(h.due_date_before)})</span></li>
        {/each}
      </ul>
    {/if}
    <button class="danger" onclick={archive}>Archive chore</button>
  {/if}
{/if}
