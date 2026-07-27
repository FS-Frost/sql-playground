import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

const envPort = Number(process.env.PORT);
const port = Number.isInteger(envPort) ? envPort : 5000;

export default defineConfig({
	plugins: [sveltekit()],
	server: {
		port,
	}
});
