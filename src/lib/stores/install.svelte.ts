import { browser } from "$app/environment";

// Solo Chrome y Edge emiten `beforeinstallprompt`; en otros navegadores `available` es siempre falso.
function createInstallStore() {
    let _prompt = $state.raw<BeforeInstallPromptEvent | null>(null);

    if (browser) {
        // El evento puede llegar antes que este módulo: src/app.html lo guarda en window.
        _prompt = window.installPrompt ?? null;
        window.addEventListener("beforeinstallprompt", (event) => (_prompt = event));
        window.addEventListener("appinstalled", () => (_prompt = null));
    }

    async function install(): Promise<void> {
        const prompt = _prompt;
        if (!prompt) return;
        // Cada evento sirve una sola vez; si se cancela, el navegador puede emitir otro.
        _prompt = null;
        try {
            await prompt.prompt();
        } catch (error) {
            console.error("failed to show install prompt", error);
        }
    }

    return {
        get available() { return _prompt !== null; },
        install,
    };
}

export const installStore = createInstallStore();
