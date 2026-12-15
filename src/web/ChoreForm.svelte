<script lang="ts">
  import type { Category, Chore, UserRef } from '../shared/types';
  import { api, OfflineError } from './api';
  import { WEEKDAYS } from './format';

  let {
    chore = null,
    categories,
    users,
    onsaved,
    oncancel,
    onunauth,
  }: {
    chore?: Chore | null;
    categories: Category[];
    users: UserRef[];
    onsaved: (c: Chore) => void;
    oncancel: () => void;
    onunauth: () => void;
  } = $props();

  // Form fields start from the chore as it was when the form opened.
  // svelte-ignore state_referenced_locally
  const init = chore;
  let title = $state(init?.title ?? '');
  let notes = $state(init?.notes ?? '');
  let categoryId = $state<string>(init?.category_id?.toString() ?? '');
  let assigneeId = $state<string>(init?.assignee_id?.toString() ?? '');
  let type = $state<'floating' | 'fixed'>(init?.schedule_type ?? 'floating');
  let n = $state(init?.interval_n ?? 1);
  let unit = $state(init?.interval_unit ?? 'week');
  let weekday = $state(init?.weekday ?? 1);
  let dueDate = $state(init?.due_date ?? '');
  let busy = $state(false);
  let error = $state('');

  async function save(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = '';
    const body: Record<string, unknown> = {
      title,
      notes,
      category_id: categoryId ? Number(categoryId) : null,
      assignee_id: assigneeId ? Number(assigneeId) : null,
      schedule_type: type,
      interval_n: Number(n),
      interval_unit: type === 'fixed' ? 'week' : unit,
    };
    if (type === 'fixed') body.weekday = Number(weekday);
    // Only send the date when the user changed it (or on create with one chosen): a changed
    // date re-anchors a fixed schedule, so we must not send it back unchanged by accident.
    if (dueDate && dueDate !== init?.due_date) body.due_date = dueDate;
    try {
      const res = chore
        ? await api<{ chore: Chore; error?: string }>(`/api/chores/${chore.id}`, body, 'PATCH')
        : await api<{ chore: Chore; error?: string }>('/api/chores', body);
      if (res.status === 401) return onunauth();
      if (res.status >= 300) throw new Error(res.data.error ?? 'Could not save.');
      onsaved(res.data.chore);
    } catch (err) {
      error = err instanceof OfflineError ? 'You are offline. Nothing was saved.' : (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<form class="card form" onsubmit={save}>
  <label>Title <input required maxlength="200" bind:value={title} /></label>
  <label>Notes <textarea rows="3" maxlength="2000" bind:value={notes}></textarea></label>

  <label>Repeats
    <select bind:value={type}>
      <option value="floating">At least every… (from when it's done)</option>
      <option value="fixed">On a fixed weekday</option>
    </select>
  </label>

  <div class="row">
    <label>Every <input type="number" min="1" max="999" bind:value={n} /></label>
    {#if type === 'floating'}
      <label>Unit
        <select bind:value={unit}>
          <option value="day">days</option>
          <option value="week">weeks</option>
          <option value="month">months</option>
          <option value="year">years</option>
        </select>
      </label>
    {:else}
      <label>weeks on
        <select bind:value={weekday}>
          {#each WEEKDAYS as name, i (i)}<option value={i}>{name}</option>{/each}
        </select>
      </label>
    {/if}
  </div>

  <label>Next due {chore ? '' : '(optional, defaults from schedule)'}
    <input type="date" bind:value={dueDate} />
  </label>
  {#if type === 'fixed' && chore}
    <p class="muted small">Changing the date or weekday re-anchors the schedule.</p>
  {/if}

  <label>Category
    <select bind:value={categoryId}>
      <option value="">None</option>
      {#each categories as c (c.id)}<option value={c.id.toString()}>{c.name}</option>{/each}
    </select>
  </label>
  <label>Assignee
    <select bind:value={assigneeId}>
      <option value="">Unassigned</option>
      {#each users as u (u.id)}<option value={u.id.toString()}>{u.name}</option>{/each}
    </select>
  </label>

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <button class="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
  <button type="button" onclick={oncancel}>Cancel</button>
</form>
