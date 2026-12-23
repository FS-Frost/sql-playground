<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import type { Tab } from "$lib/types";
  import type { ForeignKeyDraft, StructurePlan, TableDraft, TableStructure } from "$lib/structure/types";
  import { applyStructure, previewStructure } from "$lib/structure/apply";
  import { loadTable, same } from "$lib/structure/read";
  import { schemaStore } from "$lib/stores/schema.svelte";
  import { tabsStore } from "$lib/stores/tabs.svelte";
  import { logsStore } from "$lib/stores/logs.svelte";
  import { queryHistoryStore } from "$lib/stores/query-history.svelte";
  import { structureDrafts } from "$lib/stores/structure-drafts";
  import { randomUUID } from "$lib/storage";
  import type { ToastType } from "$lib/components/ui/Toast.svelte";
  import Icon from "$lib/components/ui/Icon.svelte";
  import ColumnSelectModal from "./ColumnSelectModal.svelte";
  import SqlPreviewModal from "./SqlPreviewModal.svelte";

  let {
    tab,
    ontoast,
    ondrop,
  }: {
    tab: Tab;
    ontoast: (message: string, type: ToastType) => void;
    ondrop: (table: string) => void;
  } = $props();

  // Al desmontar, `tab` ya apunta a la pestaña recién activada.
  const tabId = untrack(() => tab.id);

  const TYPES = ["INTEGER", "TEXT", "REAL", "NUMERIC", "BLOB", "VARCHAR(255)", "BOOLEAN", "DATE", "DATETIME"];
  const ACTIONS = ["NO ACTION", "RESTRICT", "SET NULL", "SET DEFAULT", "CASCADE"];

  type Section = "columns" | "indexes" | "fk";
  let section = $state<Section>("columns");
  let original = $state.raw<TableStructure | null>(null);
  let draft = $state<TableDraft | null>(null);
  let error = $state("");
  let plan = $state.raw<StructurePlan | null>(null);
  let pickingIndex = $state<number | null>(null);

  function toDraft(s: TableStructure): TableDraft {
    const { name, columns, autoincrement, indexes, foreignKeys } = s;
    return structuredClone({ name, columns, autoincrement, indexes, foreignKeys });
  }

  function emptyDraft(): TableDraft {
    const id = { key: "n0", name: "id", type: "INTEGER", notnull: false, default: "", pk: true, unique: false, generated: false };
    return { name: "", columns: [id], autoincrement: true, indexes: [], foreignKeys: [] };
  }

  function load() {
    error = "";
    try {
      original = tab.table ? loadTable(window.db, tab.table).structure : null;
      draft = original ? toDraft(original) : emptyDraft();
    } catch (e) {
      original = null;
      draft = null;
      error = (e as Error).message;
    }
  }

  const isDirty = $derived(
    draft !== null && JSON.stringify(draft) !== JSON.stringify(original ? toDraft(original) : emptyDraft()),
  );
  const readonly = $derived(!!original?.readonlyReason);

  untrack(() => {
    const saved = structureDrafts.get(tabId);
    structureDrafts.delete(tabId);
    if (saved) ({ original, draft } = saved);
    else load();
  });

  onDestroy(() => {
    if (draft && isDirty) structureDrafts.set(tabId, { original, draft: $state.snapshot(draft) });
  });

  // ===== Previsualizar y aplicar =====

  function preview() {
    error = "";
    try {
      plan = previewStructure(window.db, original, $state.snapshot(draft!));
    } catch (e) {
      error = (e as Error).message;
    }
  }

  function apply() {
    const { script } = plan!;
    const name = draft!.name.trim();
    const start = performance.now();
    const record = (success: boolean, message?: string) =>
      queryHistoryStore.append({
        sql: script,
        timestamp: Date.now(),
        success,
        durationMs: performance.now() - start,
        error: message,
      });
    try {
      applyStructure(window.db, original, plan!);
    } catch (e) {
      error = (e as Error).message;
      logsStore.add("ERROR: estructura", error);
      record(false, error);
      return;
    } finally {
      plan = null;
    }
    record(true);
    logsStore.add("Estructura", script);
    ontoast(original ? "Estructura actualizada" : `Tabla "${name}" creada`, "success");
    schemaStore.refresh();
    tabsStore.setStructureTable(tab.id, name);
    load();
  }

  // ===== Edición =====

  const canAutoincrement = $derived.by(() => {
    const pk = draft?.columns.filter((c) => c.pk) ?? [];
    return pk.length === 1 && pk[0].type.trim().toUpperCase() === "INTEGER";
  });

  function syncAutoincrement() {
    if (!canAutoincrement) draft!.autoincrement = false;
  }

  function addColumn() {
    draft!.columns.push({
      key: randomUUID(), name: "", type: "TEXT", notnull: false, default: "", pk: false, unique: false, generated: false,
    });
  }

  function removeColumn(i: number) {
    draft!.columns.splice(i, 1);
    syncAutoincrement();
  }

  function addIndex() {
    draft!.indexes.push({ key: randomUUID(), name: "", unique: false, columns: [], locked: false, sql: "" });
  }

  function addFk() {
    draft!.foreignKeys.push({
      key: randomUUID(), name: "", column: "", refTable: "", refColumn: "",
      onDelete: "NO ACTION", onUpdate: "NO ACTION", locked: false, sql: "",
    });
  }

  const columnName = (key: string) =>
    draft!.columns.find((c) => c.key === key)?.name ??
    `${original?.columns.find((c) => c.key === key)?.name ?? key} (eliminada)`;

  /** La propia tabla se referencia con su nombre actual en la base. */
  const selfName = $derived(original?.name ?? draft?.name.trim() ?? "");
  const refTables = $derived([
    ...new Set([...(selfName ? [selfName] : []), ...schemaStore.tables.map((t) => t.name)]),
  ]);

  function refColumns(fk: ForeignKeyDraft): { value: string; label: string }[] {
    if (fk.refTable && same(fk.refTable, selfName)) {
      return draft!.columns
        .filter((c) => c.name.trim())
        .map((c) => ({ value: original?.columns.find((o) => o.key === c.key)?.name ?? c.name.trim(), label: c.name }));
    }
    const table = schemaStore.tables.find((t) => same(t.name, fk.refTable));
    return (table?.columns ?? []).map((c) => ({ value: c.name, label: c.name }));
  }

  /** Incluye el valor actual aunque ya no exista, para no cambiarlo sin querer. */
  function withCurrent(options: { value: string; label: string }[], current: string) {
    if (!current) return options;
    const match = options.find((o) => same(o.value, current));
    if (match) return options.map((o) => (o === match ? { ...o, value: current } : o));
    return [{ value: current, label: `${current} (no existe)` }, ...options];
  }
</script>

<datalist id="tipos-{tab.id}">
  {#each TYPES as t}<option value={t}></option>{/each}
</datalist>

<div class="structure">
  {#if draft}
    <div class="toolbar">
      <input class="table-name" bind:value={draft.name} placeholder="nombre de la tabla" aria-label="Nombre de la tabla" disabled={readonly} />
      <div class="actions">
        {#if isDirty}
          <button class="btn-ghost" onclick={load}>Descartar</button>
        {/if}
        {#if original}
          <button class="btn-danger" onclick={() => ondrop(original!.name)}>Eliminar tabla</button>
        {/if}
        <button class="btn-primary" onclick={preview} disabled={!isDirty || readonly}>Previsualizar SQL</button>
      </div>
    </div>
  {/if}

  {#if error}
    <div class="banner error" role="alert">
      <span>{error}</span>
      {#if !draft}<button class="btn-ghost" onclick={load}>Reintentar</button>{/if}
    </div>
  {/if}
  {#if readonly}
    <div class="banner warning">Solo lectura: {original?.readonlyReason}. Puedes modificarla con SQL.</div>
  {/if}

  {#if draft}
    <div class="sections" role="tablist">
      {#each [["columns", `Columnas (${draft.columns.length})`], ["indexes", `Índices (${draft.indexes.length})`], ["fk", `Claves foráneas (${draft.foreignKeys.length})`]] as [id, label]}
        <button role="tab" aria-selected={section === id} class:active={section === id} onclick={() => (section = id as Section)}>{label}</button>
      {/each}
    </div>

    <fieldset class="content" disabled={readonly}>
      {#if section === "columns"}
        <table>
          <thead>
            <tr>
              <th>Nombre</th><th>Tipo</th><th title="Clave primaria">PK</th><th title="Autoincremento">AI</th>
              <th>NOT NULL</th><th>Único</th><th>Default</th><th></th>
            </tr>
          </thead>
          <tbody>
            {#each draft.columns as col, i (col.key)}
              <tr>
                <td><input bind:value={col.name} placeholder="nombre" aria-label="Nombre" /></td>
                <td><input bind:value={col.type} list="tipos-{tab.id}" placeholder="sin tipo" aria-label="Tipo" disabled={col.generated} onchange={syncAutoincrement} /></td>
                <td class="center"><input type="checkbox" bind:checked={col.pk} aria-label="Clave primaria" disabled={col.generated} onchange={syncAutoincrement} /></td>
                <td class="center">
                  <input
                    type="checkbox"
                    checked={col.pk && draft.autoincrement}
                    onchange={(e) => (draft!.autoincrement = e.currentTarget.checked)}
                    aria-label="Autoincremento"
                    disabled={!col.pk || !canAutoincrement}
                    title="Requiere una única clave primaria de tipo INTEGER"
                  />
                </td>
                <td class="center"><input type="checkbox" bind:checked={col.notnull} aria-label="NOT NULL" disabled={col.generated} /></td>
                <td class="center"><input type="checkbox" bind:checked={col.unique} aria-label="Único" disabled={col.generated} /></td>
                <td>
                  <input
                    bind:value={col.default}
                    placeholder={col.generated ? "columna generada" : "sin default"}
                    title="Un número, un texto o una expresión como datetime('now')"
                    aria-label="Default"
                    disabled={col.generated}
                  />
                </td>
                <td><button class="icon-btn icon-btn--danger" onclick={() => removeColumn(i)} title="Eliminar columna" aria-label="Eliminar columna"><Icon name="x" size={14} /></button></td>
              </tr>
            {/each}
          </tbody>
        </table>
        <button class="btn-ghost with-icon add" onclick={addColumn}><Icon name="plus" size={14} />Columna</button>
      {:else if section === "indexes"}
        <table>
          <thead><tr><th>Nombre</th><th>Columnas</th><th>Único</th><th></th></tr></thead>
          <tbody>
            {#each draft.indexes as ix, i (ix.key)}
              <tr>
                {#if ix.locked}
                  <td colspan="3"><code title="Parcial, por expresión o con orden: se conserva, pero no se edita aquí"><Icon name="lock" size={12} />{ix.sql}</code></td>
                {:else}
                  <td><input bind:value={ix.name} placeholder="automático" aria-label="Nombre" /></td>
                  <td><button class="picker" onclick={() => (pickingIndex = i)}>{ix.columns.map(columnName).join(", ") || "seleccionar…"}</button></td>
                  <td class="center"><input type="checkbox" bind:checked={ix.unique} aria-label="Único" /></td>
                {/if}
                <td><button class="icon-btn icon-btn--danger" onclick={() => draft!.indexes.splice(i, 1)} title="Eliminar índice" aria-label="Eliminar índice"><Icon name="x" size={14} /></button></td>
              </tr>
            {/each}
          </tbody>
        </table>
        <button class="btn-ghost with-icon add" onclick={addIndex}><Icon name="plus" size={14} />Índice</button>
      {:else}
        <table>
          <thead>
            <tr><th>Nombre</th><th>Columna</th><th>Tabla ref.</th><th>Columna ref.</th><th>ON DELETE</th><th>ON UPDATE</th><th></th></tr>
          </thead>
          <tbody>
            {#each draft.foreignKeys as fk, i (fk.key)}
              <tr>
                {#if fk.locked}
                  <td colspan="7"><code title="De varias columnas: se conserva, pero no se edita aquí"><Icon name="lock" size={12} />{fk.sql}</code></td>
                {:else}
                  <td><input bind:value={fk.name} placeholder="opcional" aria-label="Nombre" /></td>
                  <td>
                    <select bind:value={fk.column} aria-label="Columna">
                      <option value="" disabled>seleccionar…</option>
                      {#if fk.column && !draft.columns.some((c) => c.key === fk.column)}
                        <option value={fk.column}>{columnName(fk.column)}</option>
                      {/if}
                      {#each draft.columns as c (c.key)}<option value={c.key}>{c.name}</option>{/each}
                    </select>
                  </td>
                  <td>
                    <select bind:value={fk.refTable} onchange={() => (fk.refColumn = "")} aria-label="Tabla de referencia">
                      <option value="" disabled>seleccionar…</option>
                      {#each withCurrent(refTables.map((t) => ({ value: t, label: t })), fk.refTable) as t (t.value)}
                        <option value={t.value}>{t.label}</option>
                      {/each}
                    </select>
                  </td>
                  <td>
                    <select bind:value={fk.refColumn} aria-label="Columna de referencia">
                      <option value="">(clave primaria)</option>
                      {#each withCurrent(refColumns(fk), fk.refColumn) as c (c.value)}
                        <option value={c.value}>{c.label}</option>
                      {/each}
                    </select>
                  </td>
                  <td><select bind:value={fk.onDelete} aria-label="ON DELETE">{#each ACTIONS as a}<option>{a}</option>{/each}</select></td>
                  <td><select bind:value={fk.onUpdate} aria-label="ON UPDATE">{#each ACTIONS as a}<option>{a}</option>{/each}</select></td>
                  <td><button class="icon-btn icon-btn--danger" onclick={() => draft!.foreignKeys.splice(i, 1)} title="Eliminar clave foránea" aria-label="Eliminar clave foránea"><Icon name="x" size={14} /></button></td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
        <button class="btn-ghost with-icon add" onclick={addFk}><Icon name="plus" size={14} />Clave foránea</button>
      {/if}
    </fieldset>

    {#if original}
      <details>
        <summary>
          CREATE TABLE
          {#if original.constraints.length > 0}· {original.constraints.length} restricción(es) que se conservan{/if}
        </summary>
        {#if original.constraints.length > 0}
          <ul>{#each original.constraints as c}<li><code>{c}</code></li>{/each}</ul>
        {/if}
        <pre>{original.createSql}</pre>
      </details>
    {/if}
  {/if}
</div>

{#if plan}
  <SqlPreviewModal sql={plan.script} onclose={() => (plan = null)} onapply={apply} />
{/if}

{#if pickingIndex !== null && draft}
  <ColumnSelectModal
    columns={draft.columns.filter((c) => c.name.trim())}
    selected={draft.indexes[pickingIndex].columns}
    onselect={(keys) => (draft!.indexes[pickingIndex!].columns = keys)}
    onclose={() => (pickingIndex = null)}
  />
{/if}

<style>
  .structure { flex: 1; min-height: 0; display: flex; flex-direction: column; }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px;
    background: var(--bg-surface);
  }
  .table-name { width: 260px; font-weight: 600; }
  .actions { display: flex; gap: 6px; margin-left: auto; }

  .banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px; font-size: 12px; }
  .banner span { overflow-wrap: anywhere; }
  .banner.error { background: var(--error-dim); color: var(--error); }
  .banner.warning { background: var(--warning-dim); color: var(--warning); }

  .sections { display: flex; background: var(--bg-surface); border-bottom: 1px solid var(--border); }
  .sections button {
    padding: 6px 16px;
    border-radius: 0;
    border-bottom: 2px solid transparent;
    color: var(--text-secondary);
  }
  .sections button:hover { color: var(--text-primary); }
  .sections button.active { color: var(--text-primary); border-bottom-color: var(--accent-fg); }

  .content { flex: 1; min-height: 0; overflow: auto; padding: 12px; border: none; }
  table { width: 100%; border-collapse: collapse; }
  th {
    padding: 6px 8px;
    text-align: left;
    white-space: nowrap;
    font-size: 12px;
    color: var(--text-secondary);
  }
  td { padding: 3px 4px; }
  td input:not([type="checkbox"]), td select, .picker { width: 100%; min-width: 90px; font-size: 12px; }
  td input:disabled { opacity: 0.5; }
  .center { text-align: center; }
  .picker { text-align: left; background: var(--bg-input); border: 1px solid var(--border-input); }
  .picker:hover { border-color: var(--border-focus); }
  .add { margin-top: 10px; }
  td code { display: flex; align-items: center; gap: 6px; padding: 5px 4px; }
  code { font-size: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }

  details { max-height: 40%; overflow: auto; border-top: 1px solid var(--border); background: var(--bg-surface); }
  summary { padding: 8px 12px; cursor: pointer; font-size: 12px; color: var(--text-muted); }
  ul { padding: 0 12px 8px 28px; }
  pre { padding: 12px; background: var(--bg-base); font-size: 12px; color: var(--text-secondary); white-space: pre-wrap; }
</style>
