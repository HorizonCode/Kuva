import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const entry = fileURLToPath(
	new URL('../../packages/doc-viewer/src/public-viewer.ts', import.meta.url),
);

export default defineConfig({
	plugins: [svelte({ configFile: false, preprocess: vitePreprocess() })],
	base: './',
	publicDir: false,
	resolve: {
		dedupe: ['svelte'],
	},
	build: {
		outDir: 'static/vendor/kuva-doc-viewer',
		emptyOutDir: true,
		target: 'es2022',
		cssCodeSplit: false,
		minify: 'esbuild',
		sourcemap: false,
		lib: {
			entry,
			formats: ['es'],
			fileName: () => 'doc-viewer.js',
			cssFileName: 'doc-viewer',
		},
		rollupOptions: {
			output: {
				entryFileNames: 'doc-viewer.js',
				chunkFileNames: 'assets/[name]-[hash].js',
				assetFileNames: (assetInfo) =>
					assetInfo.names.some((name) => name.endsWith('.css'))
						? 'doc-viewer.css'
						: 'assets/[name]-[hash][extname]',
			},
		},
	},
});
