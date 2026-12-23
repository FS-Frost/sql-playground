<script lang="ts">
  import { schemaStore } from "$lib/stores/schema.svelte";
  import { uiSettings } from "$lib/stores/ui-settings.svelte";
  import Icon from "$lib/components/ui/Icon.svelte";
  import ContextMenu from "$lib/components/ui/ContextMenu.svelte";
  import { getStoredNumber, setString } from "$lib/storage";

  let {
    collapsed = $bindable(false),
    oninsert,
    onstructure,
    onnewtable,
    ondroptable,
  }: {
    collapsed?: boolean;
    oninsert: (sql: string) => void;
    onstructure: (table: string) => void;
    onnewtable: () => void;
    ondroptable: (table: string) => void;
  } = $props();

  const WIDTH_KEY = "sqlpg:sidebarWidth";
  let width = $state(getStoredNumber(WIDTH_KEY, 260));
  let search = $state("");
  let expanded = $state<Set<string>>(new Set());

  const filtered = $derived(
    schemaStore.tables.filter((t) => t.name.toLowerCase().includes(search.trim().toLowerCase())),
  );

  function toggleTable(name: string) {
    const next = new Set(expanded);
    next.has(name) ? next.delete(name) : next.add(name);
    expanded = next;
  }

  function selectTable(name: string) {
    const q = `SELECT * FROM "${name}" LIMIT ${uiSettings.defaultQueryLimit};`;
    oninsert(q);
  }

  let menu = $state<{ table: string; x: number; y: number } | null>(null);

  function openMenu(e: MouseEvent, table: string) {
    e.preventDefault();
    menu = { table, x: e.clientX, y: e.clientY };
  }

  // Resize
  let resizing = false;
  function startResize(e: MouseEvent) {
    e.preventDefault();
    resizing = true;
    const startX = e.clientX;
    const startW = width;
    function onMove(ev: MouseEvent) {
      if (!resizing) return;
      width = Math.max(180, Math.min(480, startW + (ev.clientX - startX)));
    }
    function onUp() {
      resizing = false;
      setString(WIDTH_KEY, String(width));
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }
</script>

{#if collapsed}
  <div class="sidebar-rail">
    <button class="icon-btn icon-btn--sm" title="Mostrar esquema (Ctrl+B)" aria-label="Mostrar esquema" onclick={() => (collapsed = false)}><Icon name="chevron-right" /></button>
  </div>
{:else}
  <aside class="sidebar" style="width: {width}px">
    <div class="sidebar__header">
      <span class="sidebar__title">Esquema</span>
      <div class="flex gap-1">
        <button class="icon-btn icon-btn--sm" title="Nueva tabla" aria-label="Nueva tabla" onclick={onnewtable}><Icon name="plus" size={14} /></button>
        <button class="icon-btn icon-btn--sm" title="Refrescar" aria-label="Refrescar" onclick={() => schemaStore.refresh()}><Icon name="refresh-cw" size={14} /></button>
        <button class="icon-btn icon-btn--sm" title="Ocultar (Ctrl+B)" aria-label="Ocultar esquema" onclick={() => (collapsed = true)}><Icon name="chevron-left" size={14} /></button>
      </div>
    </div>

    <div class="sidebar__search">
      <input type="text" placeholder="Buscar tabla…" bind:value={search} />
    </div>

    <div class="sidebar__tree">
      {#if filtered.length === 0}
        <div class="tree-empty">Sin tablas</div>
      {/if}
      {#each filtered as table (table.name)}
        <div class="tree-node">
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="tree-table" oncontextmenu={(e) => openMenu(e, table.name)}>
            <button class="tree-caret" onclick={() => toggleTable(table.name)} title="Ver columnas" aria-label="Ver columnas" aria-expanded={expanded.has(table.name)}>
              <Icon name={expanded.has(table.name) ? "chevron-down" : "chevron-right"} size={14} />
            </button>
            <button class="tree-table-name" ondblclick={() => selectTable(table.name)} onclick={() => toggleTable(table.name)} title="Doble clic: SELECT *">
              <span class="truncate">{table.name}</span>
            </button>
            <button class="icon-btn icon-btn--sm tree-run" title="Editar estructura" aria-label="Editar estructura" onclick={() => onstructure(table.name)}><Icon name="wrench" size={14} /></button>
            <button class="icon-btn icon-btn--sm tree-run" title="SELECT * FROM {table.name}" aria-label="Consultar" onclick={() => selectTable(table.name)}><Icon name="play" size={13} /></button>
          </div>
          {#if expanded.has(table.name)}
            <div class="tree-columns">
              {#each table.columns as col (col.name)}
                <div class="tree-col" title="{col.type}{col.pk ? ' · PK' : ''}{col.notnull ? ' · NOT NULL' : ''}">
                  <span class="col-name truncate">{col.name}</span>
                  {#if col.pk}<span class="col-pk"><Icon name="key-round" size={11} /></span>{/if}
                  <span class="col-type">{col.type}</span>
                </div>
              {/each}
              {#if table.columns.length === 0}
                <div class="tree-col"><span class="col-name text-muted">sin columnas</span></div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sidebar__resize" onmousedown={startResize}></div>
  </aside>
{/if}

{#if menu}
  {@const { table, x, y } = menu}
  <ContextMenu
    {x}
    {y}
    items={[
      { label: "Consultar (SELECT *)", action: () => selectTable(table) },
      { label: "Editar estructura", action: () => onstructure(table) },
      { label: "", divider: true },
      { label: "Eliminar tabla…", danger: true, action: () => ondroptable(table) },
    ]}
    onclose={() => (menu = null)}
  />
{/if}

<style>
  .sidebar {
    position: relative;
    height: 100%;
    background: var(--bg-surface);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
  }

  .sidebar-rail {
    width: 28px;
    height: 100%;
    background: var(--bg-surface);
    border-right: 1px solid var(--border);
    display: flex;
    justify-content: center;
    padding-top: 8px;
    flex-shrink: 0;
  }

  .sidebar__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 8px 0 12px;
  }
  .sidebar__title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .sidebar__search { padding: 8px 10px; }
  .sidebar__search input { width: 100%; }

  .sidebar__tree { flex: 1; overflow: auto; padding: 4px 6px; }
  .tree-empty { padding: 12px; text-align: center; color: var(--text-muted); font-size: 12px; }

  .tree-table {
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: var(--radius-sm);
  }
  .tree-table:hover { background: var(--bg-hover); }
  .tree-caret { padding: 4px 2px 4px 4px; color: var(--text-muted); }
  .tree-table-name {
    flex: 1;
    display: flex;
    align-items: center;
    padding: 4px 2px;
    color: var(--text-primary);
    text-align: left;
    font-size: 12px;
    min-width: 0;
  }
  .tree-run { opacity: 0; }
  .tree-table:hover .tree-run, .tree-run:focus-visible { opacity: 1; }

  .tree-columns { padding: 2px 0 4px 22px; }
  .tree-col {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 6px;
    font-size: 11px;
    font-family: var(--font-mono);
  }
  .col-name { color: var(--text-secondary); min-width: 0; }
  .col-pk { margin-right: auto; color: var(--text-muted); }
  .col-type { color: var(--text-muted); font-size: 10px; flex-shrink: 0; }

  .sidebar__resize {
    position: absolute;
    top: 0;
    right: -3px;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 5;
  }
  .sidebar__resize:hover { background: var(--accent-dim); }
</style>
