<script lang="ts">
  import { icons, type IconName } from "./icons";

  // Decorativo: el nombre accesible va en el botón que lo contiene.
  let { name, size = 16 }: { name: IconName; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {@html icons[name]}
</svg>

<style>
  svg { display: block; flex-shrink: 0; }
</style>
