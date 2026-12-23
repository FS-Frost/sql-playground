<script lang="ts">
  import { untrack } from "svelte";
  import type { ColumnDraft } from "$lib/structure/types";
  import Modal from "$lib/components/ui/Modal.svelte";

  let {
    columns,
    selected,
    onclose,
    onselect,
  }: {
    columns: ColumnDraft[];
    selected: string[];
    onclose: () => void;
    onselect: (keys: string[]) => void;
  } = $props();

  let search = $state("");
  // El orden importa en un índice: es el orden en que se marcan.
  let keys = $state(untrack(() => selected.filter((k) => columns.some((c) => c.key === k))));
  const filtered = $derived(columns.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase())));

  function toggle(key: string) {
    keys = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
  }

  function confirm() {
    onselect([...keys]);
    onclose();
  }
</script>

<Modal title="Columnas del índice" width="400px" {onclose}>
  <input class="search" type="text" bind:value={search} placeholder="Buscar columna…" autocomplete="off" />
  <div class="list">
    {#each filtered as col (col.key)}
      <label class:selected={keys.includes(col.key)}>
        <input type="checkbox" checked={keys.includes(col.key)} onchange={() => toggle(col.key)} />
        <span class="name">{col.name}</span>
        {#if keys.includes(col.key)}<span class="order">{keys.indexOf(col.key) + 1}</span>{/if}
      </label>
    {:else}
      <p>No se encontraron columnas.</p>
    {/each}
  </div>
  {#snippet footer()}
    <button class="btn-ghost" onclick={onclose}>Cancelar</button>
    <button class="btn-primary" onclick={confirm}>Seleccionar ({keys.length})</button>
  {/snippet}
</Modal>

<style>
  .search { width: 100%; margin-bottom: 12px; }
  .list { border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-base); }
  label {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    padding: 7px 12px;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
  }
  label:last-child { border-bottom: none; }
  label:hover { background: var(--bg-hover); }
  label.selected { background: var(--accent-dim); }
  .name { flex: 1; font-family: var(--font-mono); color: var(--text-primary); }
  .order { color: var(--text-muted); font-size: 11px; }
  p { padding: 16px; text-align: center; font-size: 12px; color: var(--text-muted); }
</style>
