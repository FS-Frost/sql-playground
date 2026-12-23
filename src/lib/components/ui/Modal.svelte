<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    title,
    width = "480px",
    onclose,
    children,
    footer,
  }: {
    title: string;
    width?: string;
    onclose: () => void;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  function handleKey(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
  }
</script>

<svelte:window onkeydown={handleKey} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="overlay" onclick={onclose} role="presentation"></div>

<div class="modal" role="dialog" aria-modal="true" aria-label={title} style:width>
  <header>
    <h2>{title}</h2>
    <button class="btn-ghost close" onclick={onclose} aria-label="Cerrar">×</button>
  </header>
  <div class="body">{@render children()}</div>
  {#if footer}
    <footer>{@render footer()}</footer>
  {/if}
</div>

<style>
  .overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); z-index: 1100; }
  .modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 1101;
    max-width: calc(100vw - 32px);
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border);
  }
  h2 { font-size: 15px; color: var(--text-heading); }
  .close { font-size: 20px; line-height: 1; padding: 0 6px; }
  .body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 20px; }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 20px;
    border-top: 1px solid var(--border);
  }
</style>
