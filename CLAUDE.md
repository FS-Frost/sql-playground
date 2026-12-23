# sql-playground

Playground de SQLite en el navegador (sql.js/WASM), sin backend. SvelteKit estático + Svelte 5 + TypeScript, desplegado en GitHub Pages.

## Comandos

- `bun install`
- `bun run dev`: http://localhost:5000 (o `PORT`)
- `bun run check`: chequeo de tipos
- `bun run test`: tests de `tests/` contra el SQLite de `static/`; el CI corre ambos antes de desplegar
- `bun run build`: genera `build/`

Cada push a `main` despliega (`.github/workflows/main.yml`).

## Estructura

- `src/routes/+page.svelte`: única página; compone el layout, los modales y los atajos globales
- `src/lib/components/{layout,sql,table,ui}`: componentes
- `src/lib/structure/`: motor del editor de estructura (`parse` → `read` → `generate` → `apply`), sin dependencias de Svelte
- `src/lib/stores/*.svelte.ts`: estado global con runes
- `src/lib/db.ts`: acceso a la base; `window.db` se inicializa en `src/app.html`
- `src/lib/monaco.ts`: Monaco incluido en la app, con carga diferida
- `src/service-worker.ts`: copia sin conexión; solo se registra en el build, no en desarrollo
- `src/lib/storage.ts`: helpers de `localStorage`

## Vocabulario

- **Toolbar**: barra superior, `src/lib/components/layout/Toolbar.svelte`
- **Build info**: SHA, rama y autor del despliegue. Se lee con `getBuildInfo()` (`src/lib/buildInfo.ts`) desde `build-info.json`, que el CI genera. El de `static/` es un valor fijo para desarrollo.
- **Estructura** (de una tabla): columnas, índices, claves foráneas y restricciones `CHECK`. No incluye las filas.
- **Reconstruir** (una tabla): crear una nueva, copiar los datos, borrar la antigua y renombrar. SQLite lo exige para cambiar tipo, `NOT NULL`, `UNIQUE` o claves foráneas.

## Reglas

- La app siempre debe mostrar un enlace visible al repo (https://github.com/FS-Frost/sql-playground). Va en la toolbar; no quitarlo en rediseños.
- Textos de la interfaz en español.
- Colores, bordes y radios mediante las variables CSS de `src/routes/styles.css`, compatibles con tema claro y oscuro.
- Interfaz minimalista:
  - Íconos de línea de Lucide, del color del texto; el logo de GitHub es la única excepción. No usar emojis ni glifos de texto como íconos.
  - El azul oscuro se reserva para la acción principal, lo activo y el foco; el rojo, para errores y acciones destructivas. El resto, en grises.
  - `--accent` es para rellenos con texto blanco; `--accent-fg`, para líneas, íconos y texto (en tema oscuro es más claro).
- Contraste mínimo WCAG AA, verificado en `tests/contrast.test.ts`; los campos usan `--border-input`.
- La app es una PWA y debe funcionar sin conexión: no cargar nada desde un CDN.
- El service worker solo borra sus propias cachés (`sql-playground-*`): `github.io` las comparte con los demás repos.
- La app se sirve bajo `/sql-playground/`: usar rutas relativas para los archivos de `static/`.
- La base vive solo en memoria y se vuelve a sembrar en cada recarga; no persistirla sin acordarlo antes.
- Todo cambio de estructura hecho desde la interfaz muestra el SQL antes de aplicarse y corre en una transacción: se aplica completo o nada.
- Al reconstruir una tabla:
  - Partir del `CREATE TABLE` original de `sqlite_master`: `PRAGMA table_info` no informa los `CHECK`.
  - Usar `foreign_keys=OFF` y `legacy_alter_table=ON` (sin esto falla si una vista usa la tabla). `foreign_keys` se fija fuera de la transacción (dentro no tiene efecto); `legacy_alter_table`, solo durante la reconstrucción, porque impide que un renombre actualice las otras tablas. Restaurar ambos al terminar.
  - Recrear índices y triggers, que se pierden con el `DROP TABLE`.
