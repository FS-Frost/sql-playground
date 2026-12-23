// Monaco incluido en la app (no desde un CDN) para que funcione sin conexión.
// El worker va incrustado porque SvelteKit no lo lista entre los archivos del service worker.
// Solo el editor y el lenguaje SQL. Importar de forma diferida: necesita el navegador.
import "monaco-editor/esm/vs/editor/edcore.main";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker&inline";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export * from "monaco-editor/esm/vs/editor/editor.api";
