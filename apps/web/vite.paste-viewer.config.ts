import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const entry = fileURLToPath(
	new URL('../../packages/code-editor/src/paste-viewer.ts', import.meta.url),
);

export default defineConfig({
	plugins: [svelte({ configFile: false, preprocess: vitePreprocess() })],
	base: './',
	publicDir: false,
	resolve: {
		dedupe: ['svelte', 'monaco-editor'],
	},
	build: {
		outDir: 'static/vendor/kuva-code-editor',
		emptyOutDir: true,
		target: 'es2022',
		cssCodeSplit: false,
		minify: 'esbuild',
		sourcemap: false,
		lib: {
			entry,
			formats: ['es'],
			fileName: () => 'paste-viewer.js',
			cssFileName: 'paste-viewer',
		},
		rollupOptions: {
			output: {
				entryFileNames: 'paste-viewer.js',
				chunkFileNames: 'assets/[name]-[hash].js',
				assetFileNames: (assetInfo) =>
					assetInfo.names.some((name) => name.endsWith('.css'))
						? 'paste-viewer.css'
						: 'assets/[name]-[hash][extname]',
			},
		},
	},
	worker: {
		format: 'es',
	},
});
