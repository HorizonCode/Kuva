import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import adapter from '@sveltejs/adapter-bun';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { build, defineConfig, type Plugin } from 'vite';

const appRoot = fileURLToPath(new URL('.', import.meta.url));
const pasteViewerConfig = fileURLToPath(new URL('./vite.paste-viewer.config.ts', import.meta.url));

function pasteViewerWatcher(): Plugin {
	return {
		name: 'kuva-paste-viewer-watcher',
		apply: 'serve',
		async configureServer(server) {
			try {
				const watcher = await build({
					configFile: pasteViewerConfig,
					root: appRoot,
					clearScreen: false,
					build: { watch: { buildDelay: 150 }, emptyOutDir: false },
				});

				if (!Array.isArray(watcher) && 'on' in watcher) {
					watcher.on('event', (event) => {
						if (event.code === 'END') server.ws.send({ type: 'full-reload', path: '*' });
					});
					server.httpServer?.once('close', () => void watcher.close());
				}

				server.config.logger.info(
					'[kuva] watching shared editor changes for the public paste viewer',
				);
			} catch (error) {
				server.config.logger.error(
					`[kuva] could not start the public paste viewer watcher: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		},
	};
}

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:3001';
const webPort = Number(process.env.DEV_WEB_PORT ?? 5173);

const proxy = {
	'/api': { target: apiTarget, changeOrigin: true, ws: true },
	'/t/': { target: apiTarget, changeOrigin: true },
	'/og-card.png': { target: apiTarget, changeOrigin: true },
	// Page routes are served by SvelteKit; only raw delivery stays on the API.
	'^/(i|f|p)/[^/]+/raw': { target: apiTarget, changeOrigin: true },
	'^/d/[^/]+/(raw|thumb)/[^/]+': { target: apiTarget, changeOrigin: true },
};

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			preprocess: vitePreprocess(),
			adapter: adapter({ out: 'build', precompress: true }),
			csrf: { trustedOrigins: [] },
		}),
		pasteViewerWatcher(),
	],
	server: { port: webPort, strictPort: true, proxy },
	preview: { proxy },
});
