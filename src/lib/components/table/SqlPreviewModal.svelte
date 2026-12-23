<script lang="ts">
  import Modal from "$lib/components/ui/Modal.svelte";

  let { sql, onclose, onapply }: { sql: string; onclose: () => void; onapply: () => void } = $props();
</script>

<Modal title="Previsualización SQL" width="720px" {onclose}>
  {#if sql}
    <p class="hint">Este SQL ya se probó sin dejar cambios. Se aplica completo o nada.</p>
    <pre>{sql}</pre>
  {:else}
    <p class="hint">Sin cambios que aplicar.</p>
  {/if}
  {#snippet footer()}
    <button class="btn-ghost" onclick={onclose}>Cancelar</button>
    <button class="btn-primary" onclick={onapply} disabled={!sql}>Aplicar</button>
  {/snippet}
</Modal>

<style>
  .hint { font-size: 12px; color: var(--text-secondary); }
  pre {
    margin-top: 12px;
    padding: 12px 14px;
    background: var(--bg-base);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--text-primary);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
