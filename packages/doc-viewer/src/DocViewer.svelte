<script lang="ts">
	import { Loader2 } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import type { DocViewerElement } from './types';

	let {
		src,
		filename,
		height = 'clamp(420px, 68vh, 760px)',
		theme = 'dark',
		minimal = false,
		cssVariables = {},
		baseUrl = '/vendor/docviewkit',
		onError,
		onReady,
	}: {
		/** Same-origin URL of the file bytes. */
		src: string;
		filename: string;
		height?: string;
		theme?: 'auto' | 'light' | 'dark';
		/** Hides the viewer chrome, useful for inline thumbnails. */
		minimal?: boolean;
		/** Overrides the viewer's --dv-* theme variables. */
		cssVariables?: Record<string, string>;
		/** Where the viewer's self-hosted runtime assets are served from. */
		baseUrl?: string;
		onError?: (message: string) => void;
		onReady?: () => void;
	} = $props();

	let host = $state<HTMLDivElement>();
	let viewer = $state<DocViewerElement>();
	let loading = $state(true);
	let error = $state('');
	let openToken = 0;

	function describe(cause: unknown): string {
		if (cause && typeof cause === 'object' && 'message' in cause) {
			return String((cause as { message: unknown }).message);
		}
		return typeof cause === 'string' ? cause : 'This document could not be opened.';
	}

	async function display(element: DocViewerElement, source: string, name: string) {
		const token = ++openToken;
		loading = true;
		error = '';

		try {
			const response = await fetch(source, { credentials: 'same-origin' });
			if (!response.ok) {
				throw new Error(`The document could not be downloaded (${response.status}).`);
			}
			const blob = await response.blob();
			if (token !== openToken) return;

			const file = new File([blob], name, {
				type: blob.type || 'application/octet-stream',
			});
			await element.open(file);
			if (token !== openToken) return;

			loading = false;
			onReady?.();
		} catch (cause) {
			if (token !== openToken) return;
			loading = false;
			error = describe(cause);
			onError?.(error);
		}
	}

	onMount(() => {
		let disposed = false;
		let element: DocViewerElement | undefined;

		void (async () => {
			try {
				const base = baseUrl.replace(/\/+$/, '');
				await import(/* @vite-ignore */ `${base}/viewer.js`);
				if (disposed || !host) return;

				element = document.createElement('docviewkit-viewer') as DocViewerElement;
				element.setAttribute('theme', theme);
				element.setAttribute('aria-label', `${filename} preview`);
				element.style.display = 'block';
				element.style.width = '100%';
				element.style.height = '100%';
				for (const [property, value] of Object.entries(cssVariables)) {
					element.style.setProperty(property, value);
				}

				// Optional Office/PDF/OFD families load their Wasm on first use.
				const formatPack = import(/* @vite-ignore */ `${base}/extended-formats.js`).then(
					(module: { extendedFormatPack: unknown }) => module.extendedFormatPack,
				);
				element.config = { theme, minimal, engine: { formatPack: () => formatPack } };

				host.appendChild(element);
				viewer = element;
			} catch (cause) {
				if (disposed) return;
				loading = false;
				error = describe(cause);
				onError?.(error);
			}
		})();

		return () => {
			disposed = true;
			openToken += 1;
			viewer = undefined;
			if (element) {
				void element.close().catch(() => {});
				element.destroy();
				element.remove();
			}
		};
	});

	$effect(() => {
		const source = src;
		const name = filename;
		const element = viewer;
		if (!element) return;
		void display(element, source, name);
	});
</script>

<div class="doc-shell" style:height aria-busy={loading}>
	<div class="doc-host" bind:this={host}></div>
	{#if loading}
		<div class="doc-status">
			<span class="doc-spinner" aria-hidden="true"><Loader2 size={14} /></span>
			Preparing document…
		</div>
	{/if}
	{#if error}
		<div class="doc-error">
			<p>{error}</p>
			<a class="doc-download" href={src} download={filename}>Download file</a>
		</div>
	{/if}
</div>

<style>
	.doc-shell {
		position: relative;
		overflow: hidden;
		background: var(--mantle, #141417);
	}

	.doc-host {
		width: 100%;
		height: 100%;
	}

	.doc-status {
		position: absolute;
		inset: 0;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		background: var(--mantle, #141417);
		color: var(--overlay0, #7c7c86);
		font-size: 10px;
	}

	.doc-spinner {
		display: inline-flex;
		color: var(--mauve, #c9b8ff);
		animation: doc-spin 1s linear infinite;
	}

	.doc-error {
		position: absolute;
		inset: 0;
		z-index: 11;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-direction: column;
		gap: 0.75rem;
		overflow: auto;
		padding: 1.5rem;
		background: var(--mantle, #141417);
		color: var(--overlay0, #7c7c86);
		text-align: center;
		font-size: 12px;
	}

	.doc-error p {
		margin: 0;
		max-width: 28rem;
		line-height: 1.6;
	}

	.doc-download {
		display: inline-flex;
		align-items: center;
		border-radius: 0.6rem;
		background: var(--mauve, #c9b8ff);
		padding: 0.5rem 0.8rem;
		color: var(--crust, #09090b);
		font-size: 11px;
		font-weight: 600;
		text-decoration: none;
	}

	@keyframes doc-spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
