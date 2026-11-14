<script lang="ts">
	import { Loader2 } from '@lucide/svelte';
	import FilePreviewFallback from './FilePreviewFallback.svelte';
	import {
		PSD_PREVIEW_MAX_BYTES,
		PSD_PREVIEW_MAX_PIXELS,
		type PsdPreviewFailureReason,
		type PsdPreviewWorkerRequest,
		type PsdPreviewWorkerResponse,
	} from '#lib/psd-preview.ts';

	let {
		src,
		filename,
		sizeBytes,
	}: {
		src: string;
		filename: string;
		sizeBytes: number;
	} = $props();

	const failureMessages: Record<PsdPreviewFailureReason, string> = {
		invalid: 'This PSD preview could not be read. Download it to open it on your device.',
		'too-many-pixels':
			'This PSD is too large to preview here. Download it to open it on your device.',
		'no-composite':
			'This PSD does not include a readable flattened preview. Download it to open it on your device.',
	};
	const tooLargeMessage =
		'This PSD is too large to preview here. Download it to open it on your device.';
	const loadErrorMessage =
		'This PSD preview could not be loaded. Download it to open it on your device.';

	let canvas = $state<HTMLCanvasElement | null>(null);
	let status = $state<'loading' | 'ready' | 'fallback'>('loading');
	let errorMessage = $state('');
	let preview = $state<{ width: number; height: number; pixels: Uint8ClampedArray } | null>(null);
	let requestId = 0;

	$effect(() => {
		const source = src;
		const bytes = sizeBytes;
		const id = ++requestId;
		status = 'loading';
		errorMessage = '';
		preview = null;

		if (bytes > PSD_PREVIEW_MAX_BYTES) {
			status = 'fallback';
			errorMessage = tooLargeMessage;
			return;
		}

		const controller = new AbortController();
		let worker: Worker;

		try {
			worker = new Worker(new URL('../workers/psd-preview.worker.ts', import.meta.url), {
				type: 'module',
			});
		} catch {
			status = 'fallback';
			errorMessage = loadErrorMessage;
			return;
		}

		worker.onmessage = (event: MessageEvent<PsdPreviewWorkerResponse>) => {
			if (id !== requestId) return;
			const message = event.data;
			if (message.type === 'ready') {
				preview = { width: message.width, height: message.height, pixels: message.pixels };
				status = 'ready';
			} else {
				status = 'fallback';
				errorMessage = failureMessages[message.reason];
			}
			worker.terminate();
		};
		worker.onerror = () => {
			if (id !== requestId) return;
			status = 'fallback';
			errorMessage = loadErrorMessage;
			worker.terminate();
		};

		void (async () => {
			try {
				const response = await fetch(source, {
					signal: controller.signal,
					credentials: 'same-origin',
				});
				if (!response.ok) throw new Error('PSD request failed');

				const contentLength = Number(response.headers.get('content-length') ?? 0);
				if (contentLength > PSD_PREVIEW_MAX_BYTES) {
					status = 'fallback';
					errorMessage = tooLargeMessage;
					worker.terminate();
					return;
				}

				const buffer = await response.arrayBuffer();
				if (id !== requestId) return;
				if (buffer.byteLength > PSD_PREVIEW_MAX_BYTES) {
					status = 'fallback';
					errorMessage = tooLargeMessage;
					worker.terminate();
					return;
				}

				const request: PsdPreviewWorkerRequest = {
					id,
					buffer,
					maxPixels: PSD_PREVIEW_MAX_PIXELS,
				};
				worker.postMessage(request, [buffer]);
			} catch {
				if (id !== requestId || controller.signal.aborted) return;
				status = 'fallback';
				errorMessage = loadErrorMessage;
				worker.terminate();
			}
		})();

		return () => {
			controller.abort();
			worker.terminate();
		};
	});

	$effect(() => {
		const image = preview;
		const target = canvas;
		if (!image || !target) return;

		target.width = image.width;
		target.height = image.height;
		const context = target.getContext('2d');
		context?.putImageData(
			new ImageData(image.pixels as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
			0,
			0,
		);
	});
</script>

{#if status === 'fallback'}
	<FilePreviewFallback message={errorMessage} />
{:else}
	<div class="glass overflow-hidden rounded-2xl">
		<div
			class="flex items-center justify-between gap-3 border-b border-white/[0.055] px-4 py-3 sm:px-5"
		>
			<p class="text-subtext0 font-mono text-[10px] font-semibold tracking-[0.12em] uppercase">
				PSD preview
			</p>
			<span class="text-overlay0 font-mono text-[9px] tracking-[0.08em] uppercase">
				Flattened composite
			</span>
		</div>
		<div class="bg-crust/20 relative flex min-h-[18rem] items-center justify-center p-4 sm:p-6">
			<div
				role="img"
				aria-label={`Flattened preview of ${filename}`}
				class="flex max-h-[70vh] max-w-full items-center justify-center"
			>
				<canvas
					bind:this={canvas}
					class="block max-h-[70vh] max-w-full rounded-lg shadow-[0_24px_70px_-30px_rgba(0,0,0,0.9)] {status ===
					'ready'
						? 'visible'
						: 'invisible'}"
				></canvas>
			</div>
			{#if status === 'loading'}
				<div class="absolute inset-0 grid place-items-center">
					<div class="flex flex-col items-center gap-2 text-center">
						<Loader2 class="text-mauve size-5 animate-spin" aria-hidden="true" />
						<p class="text-overlay0 text-[11px]">Rendering PSD preview…</p>
					</div>
				</div>
			{/if}
		</div>
	</div>
{/if}
