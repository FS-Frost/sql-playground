/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { base, build, files, prerendered, version } from "$service-worker";

const sw = self as unknown as ServiceWorkerGlobalScope;

// github.io comparte las cachés entre todos los repos del usuario: tocar solo las propias.
const PREFIX = "sql-playground-";
const CACHE = PREFIX + version;
const PAGE = `${base}/`;
const NETWORK_TIMEOUT = 3000;

const immutable = new Set(build);
const assets = new Set([...build, ...files.filter((f) => !f.startsWith(`${base}/img/`)), ...prerendered]);

sw.addEventListener("install", (event) => event.waitUntil(precache()));

async function precache(): Promise<void> {
    const cache = await caches.open(CACHE);
    try {
        // "reload" evita guardar copias viejas de la caché HTTP.
        await cache.addAll([...assets].map((url) => new Request(url, { cache: "reload" })));

        // Durante un despliegue, el CDN puede entregar todavía la página anterior, que pide
        // archivos que ya no existen. En ese caso se falla y el navegador reintenta después.
        const html = await (await cache.match(PAGE))!.text();
        const used = html.match(/_app\/immutable\/[\w./-]+/g) ?? [];
        if (used.some((path) => !immutable.has(`${base}/${path}`))) throw new Error("La página es de otra versión");
    } catch (error) {
        await caches.delete(CACHE);
        throw error;
    }
}

// Sin skipWaiting: una pestaña abierta conserva los archivos de su versión.
sw.addEventListener("activate", (event) => event.waitUntil(removeOldCaches()));

async function removeOldCaches(): Promise<void> {
    for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
}

sw.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== sw.location.origin) return;
    if (request.mode === "navigate") event.respondWith(networkFirst(request, PAGE));
    else if (immutable.has(url.pathname)) event.respondWith(cacheFirst(request, url.pathname));
    else if (assets.has(url.pathname)) event.respondWith(networkFirst(request, url.pathname));
});

/** Archivos con hash en el nombre: nunca cambian. */
async function cacheFirst(request: Request, key: string): Promise<Response> {
    const cached = await (await caches.open(CACHE)).match(key);
    return cached ?? fetch(request);
}

/** Con conexión se usa siempre lo último publicado; la copia es para cuando no hay red o tarda. */
async function networkFirst(request: Request, key: string): Promise<Response> {
    const cached = await (await caches.open(CACHE)).match(key);
    if (!cached) return fetch(request);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Response>((resolve) => {
        timer = setTimeout(() => resolve(cached), NETWORK_TIMEOUT);
    });
    const network = fetch(request).then(
        (response) => (response.status >= 500 ? cached : response),
        () => cached,
    );
    return Promise.race([network, timeout]).finally(() => clearTimeout(timer));
}
