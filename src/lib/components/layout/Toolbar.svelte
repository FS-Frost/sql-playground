<script lang="ts">
  import { onMount } from "svelte";
  import { getBuildInfo } from "$lib/buildInfo";
  import Icon from "$lib/components/ui/Icon.svelte";
  import { installStore } from "$lib/stores/install.svelte";
  import { themeStore } from "$lib/stores/theme.svelte";

  let {
    onomnibox,
    onhistory,
    onsettings,
  }: {
    onomnibox: () => void;
    onhistory: () => void;
    onsettings: () => void;
  } = $props();

  const REPO_URL = "https://github.com/FS-Frost/sql-playground";

  let shortSha = $state("");
  const repoTitle = $derived(shortSha ? `Ver código en GitHub (${shortSha})` : "Ver código en GitHub");

  onMount(async () => {
    try {
      shortSha = (await getBuildInfo()).sha.substring(0, 7);
    } catch (error) {
      console.error("failed to load build info", error);
    }
  });
</script>

<header class="toolbar">
  <div class="toolbar__brand">
    <svg class="brand-mark" width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <path d="M0 0h7v7H0zM7 7h7v7H7z" />
    </svg>
    <span class="brand-name">SQL Playground</span>
  </div>

  <button class="omnibox-trigger" onclick={onomnibox} title="Buscar / comandos">
    <span>Buscar tablas, acciones…</span>
    <kbd>Ctrl K</kbd>
  </button>

  <div class="toolbar__actions">
    {#if installStore.available}
      <button class="btn-ghost with-icon install-btn" onclick={() => installStore.install()} title="Instalar como app; funciona sin conexión" aria-label="Instalar app">
        <Icon name="download" /><span class="install-btn__label">Instalar app</span>
      </button>
    {/if}
    <button class="icon-btn" onclick={onhistory} title="Historial (Ctrl+H)" aria-label="Historial"><Icon name="history" /></button>
    <button class="icon-btn" onclick={onsettings} title="Ajustes" aria-label="Ajustes"><Icon name="settings" /></button>
    <button class="icon-btn" onclick={() => themeStore.toggle()} title="Cambiar tema" aria-label="Cambiar tema">
      <Icon name={themeStore.theme === "dark" ? "sun" : "moon"} />
    </button>
    <a
      class="icon-btn"
      href={REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      title={repoTitle}
      aria-label="Ver código en GitHub"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path fill-rule="evenodd" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
      </svg>
    </a>
  </div>
</header>

<style>
  .toolbar {
    height: var(--toolbar-height);
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 0 12px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }

  .toolbar__brand {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .brand-mark { color: var(--accent-fg); }
  .brand-name { font-weight: 600; color: var(--text-heading); font-size: 13px; }

  .omnibox-trigger {
    flex: 1;
    max-width: 440px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 5px 12px;
    background: var(--bg-base);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--text-muted);
    font-size: 12px;
  }
  .omnibox-trigger:hover { border-color: var(--border-strong); background: var(--bg-hover); }
  .omnibox-trigger kbd {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 6px;
    color: var(--text-muted);
  }

  .toolbar__actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .install-btn { height: 28px; padding: 0 8px; border-radius: var(--radius-sm); font-size: 12px; }
  @media (max-width: 720px) {
    .install-btn__label { display: none; }
  }
</style>
