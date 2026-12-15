<script lang="ts">
  import type { Category } from '../shared/types';
  import { api, OfflineError } from './api';

  let { categories, onchanged }: { categories: Category[]; onchanged: () => void } = $props();
  let name = $state('');
  let error = $state('');

  async function run(fn: () => Promise<{ status: number; data: { error?: string } }>) {
    error = '';
    try {
      const { status, data } = await fn();
      if (status >= 300) throw new Error(data.error ?? 'Could not save.');
      onchanged();
    } catch (e) {
      error = e instanceof OfflineError ? 'You are offline. Nothing was saved.' : (e as Error).message;
    }
  }

  async function add(e: SubmitEvent) {
    e.preventDefault();
    await run(() => api('/api/categories', { name }));
    if (!error) name = '';
  }

  async function rename(c: Category) {
    const next = prompt('Rename category', c.name)?.trim();
    if (next && next !== c.name) await run(() => api(`/api/categories/${c.id}`, { name: next }, 'PATCH'));
  }

  async function remove(c: Category) {
    if (confirm(`Delete "${c.name}"? Chores in it become uncategorized.`))
      await run(() => api(`/api/categories/${c.id}`, undefined, 'DELETE'));
  }
</script>

<div class="card">
  <h3>Categories</h3>
  <ul class="plain">
    {#each categories as c (c.id)}
      <li class="cat">
        <span>{c.name}</span>
        <button class="small" onclick={() => rename(c)}>Rename</button>
        <button class="small" onclick={() => remove(c)}>Delete</button>
      </li>
    {/each}
  </ul>
  <form class="row" onsubmit={add}>
    <input placeholder="New category" aria-label="New category" bind:value={name} maxlength="60" required />
    <button class="primary small" type="submit">Add</button>
  </form>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>
