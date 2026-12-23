import type { Database } from "sql.js";

declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}

	interface BeforeInstallPromptEvent extends Event {
		prompt(): Promise<unknown>;
	}

	interface Window {
		db: Database;
		installPrompt?: BeforeInstallPromptEvent;
	}

	interface WindowEventMap {
		beforeinstallprompt: BeforeInstallPromptEvent;
	}
}

export { };
