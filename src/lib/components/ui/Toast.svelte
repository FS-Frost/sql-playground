<script module lang="ts">
  export type ToastType = 'success' | 'error' | 'info' | 'warning';
  export interface ToastItem {
    id: string;
    type: ToastType;
    message: string;
  }
</script>

<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  const ICONS: Partial<Record<ToastType, IconName>> = {
    success: "check",
    error: "circle-alert",
    warning: "triangle-alert",
  };

  let toasts = $state<ToastItem[]>([]);
  let counter = 0;

  export function showToast(message: string, type: ToastType = 'info') {
    const id = `${Date.now()}-${counter++}`;
    toasts = [...toasts, { id, type, message }];
    setTimeout(() => {
      toasts = toasts.filter((t) => t.id !== id);
    }, 4000);
  }
</script>

<div class="toast-container" role="region" aria-label="Notificaciones">
  {#each toasts as toast (toast.id)}
    <div class="toast toast--{toast.type}" role="alert">
      {#if ICONS[toast.type]}<span class="toast__icon"><Icon name={ICONS[toast.type]!} /></span>{/if}
      <span class="toast__text">{toast.message}</span>
      <button class="icon-btn icon-btn--sm" title="Cerrar" onclick={() => (toasts = toasts.filter((t) => t.id !== toast.id))} aria-label="Cerrar"><Icon name="x" size={14} /></button>
    </div>
  {/each}
</div>

<style>
  .toast-container {
    position: fixed;
    bottom: 20px;
    right: 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 1000;
    max-width: 400px;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: var(--radius);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    box-shadow: var(--shadow);
    animation: slide-in 0.2s ease;
    font-size: 13px;
  }

  .toast__icon { color: var(--text-muted); }
  .toast__text { flex: 1; }
  .toast--error .toast__icon { color: var(--error); }
  .toast--warning .toast__icon { color: var(--warning); }

  @keyframes slide-in {
    from { transform: translateX(100%); opacity: 0; }
    to   { transform: translateX(0);    opacity: 1; }
  }
</style>
