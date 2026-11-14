<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { CloudUpload, X } from '@lucide/svelte';
	import { fade } from 'svelte/transition';
	import MorphText from '#lib/components/MorphText.svelte';
	import { fileTypeMeta } from '#lib/file-icons.ts';
	import { gallery } from '#lib/realtime/gallery.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn } from '#lib/utils.ts';
	import ProgressRing from './ProgressRing.svelte';

	let { showProgress = true }: { showProgress?: boolean } = $props();

	let dragDepth = 0;
	let dragging = $state(false);
	let dragResetTimer: ReturnType<typeof setTimeout> | null = null;
	const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

	$effect(() => {
		if (!showProgress) {
			for (const timer of dismissTimers.values()) clearTimeout(timer);
			dismissTimers.clear();
			return;
		}
		for (const task of gallery.tasks) {
			if (task.status !== 'done' || dismissTimers.has(task.id)) continue;
			const timer = setTimeout(() => {
				dismissTimers.delete(task.id);
				gallery.dismissTask(task.id);
			}, 4000);
			dismissTimers.set(task.id, timer);
		}
	});

	function hasFiles(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files');
	}

	function clearDragResetTimer(): void {
		if (dragResetTimer) clearTimeout(dragResetTimer);
		dragResetTimer = null;
	}

	function resetDrag(): void {
		clearDragResetTimer();
		dragDepth = 0;
		dragging = false;
	}

	/** dragover repeats while a file is over the page; stop receiving it and the drag is over. */
	function armDragReset(): void {
		clearDragResetTimer();
		dragResetTimer = setTimeout(resetDrag, 1_500);
	}

	function onDragEnter(event: DragEvent): void {
		if (!hasFiles(event)) return;
		event.preventDefault();
		dragDepth += 1;
		dragging = true;
		armDragReset();
	}

	function onDragOver(event: DragEvent): void {
		if (!hasFiles(event)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		armDragReset();
	}

	function onDragLeave(event: DragEvent): void {
		if (!event.relatedTarget) {
			resetDrag();
			return;
		}
		if (!hasFiles(event)) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) resetDrag();
	}

	/** Capture phase so a child drop handler cannot leave the overlay visible. */
	function onDropReset(): void {
		resetDrag();
	}

	function onDrop(event: DragEvent): void {
		resetDrag();
		if (!hasFiles(event)) return;
		event.preventDefault();
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (files.length) void gallery.uploadFiles(files);
	}

	function onDragEnd(): void {
		resetDrag();
	}

	function onWindowBlur(): void {
		resetDrag();
	}

	function onPaste(event: ClipboardEvent): void {
		const target = event.target as HTMLElement | null;
		if (
			target &&
			(target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
		) {
			return;
		}
		const items = event.clipboardData?.items;
		if (!items) return;
		const files: File[] = [];
		for (const item of Array.from(items)) {
			if (item.kind !== 'file') continue;
			const file = item.getAsFile();
			if (file?.type.startsWith('image/')) files.push(file);
		}
		if (files.length === 0) return;
		event.preventDefault();
		toasts.info(
			files.length === 1 ? 'Image pasted' : 'Images pasted',
			`Uploading ${files.length} ${files.length === 1 ? 'image' : 'images'}…`,
		);
		void gallery.uploadFiles(files);
	}

	onMount(() => {
		window.addEventListener('dragenter', onDragEnter);
		window.addEventListener('dragover', onDragOver);
		window.addEventListener('dragleave', onDragLeave);
		window.addEventListener('drop', onDropReset, true);
		window.addEventListener('drop', onDrop);
		window.addEventListener('dragend', onDragEnd);
		window.addEventListener('blur', onWindowBlur);
		window.addEventListener('paste', onPaste);
		return () => {
			window.removeEventListener('dragenter', onDragEnter);
			window.removeEventListener('dragover', onDragOver);
			window.removeEventListener('dragleave', onDragLeave);
			window.removeEventListener('drop', onDropReset, true);
			window.removeEventListener('drop', onDrop);
			window.removeEventListener('dragend', onDragEnd);
			window.removeEventListener('blur', onWindowBlur);
			window.removeEventListener('paste', onPaste);
		};
	});

	onDestroy(() => {
		clearDragResetTimer();
		for (const timer of dismissTimers.values()) clearTimeout(timer);
		dismissTimers.clear();
	});
</script>

{#if dragging}
	<div
		class="bg-crust/70 pointer-events-none fixed inset-0 z-[90] grid place-items-center p-6 backdrop-blur-xl"
		transition:fade={{ duration: 120 }}
		aria-hidden="true"
	>
		<div
			class="glass border-mauve/40 flex w-full max-w-lg flex-col items-center rounded-[var(--radius-4xl)] border-2 border-dashed px-10 py-14 text-center shadow-[0_30px_120px_rgba(0,0,0,0.55),0_0_90px_rgba(201,184,255,0.1)]"
		>
			<div
				class="border-mauve/20 bg-mauve/10 text-mauve mb-5 grid size-16 place-items-center rounded-2xl border"
			>
				<CloudUpload class="size-8" />
			</div>
			<p class="text-xl font-semibold tracking-[-0.03em]">Drop to host instantly</p>
			<p class="text-subtext0 mt-1.5 text-sm">Release anywhere to upload to your gallery.</p>
		</div>
	</div>
{/if}

{#if showProgress && gallery.tasks.length > 0}
	<div
		class="glass fixed right-3 bottom-24 z-[80] w-[min(340px,calc(100vw-1.5rem))] rounded-[var(--radius-xl)] p-3 shadow-[0_24px_70px_rgba(0,0,0,0.5)] lg:right-5 lg:bottom-5"
		aria-live="polite"
		aria-label="Upload progress"
	>
		<div class="mb-2 flex items-center justify-between gap-3">
			<div class="flex items-center gap-2">
				<ProgressRing progress={gallery.uploadProgress} size={26} stroke={2.5} />
				<p class="text-text text-xs font-semibold">
					<MorphText text={gallery.isUploading ? 'Uploading' : 'Uploads finished'} scale={false} />
				</p>
			</div>
			<span class="text-overlay0 text-[10px]">
				<MorphText text={`${gallery.tasks.length} files`} scale={false} />
			</span>
		</div>
		<ul class="max-h-36 space-y-1.5 overflow-y-auto">
			{#each gallery.tasks as task (task.id)}
				{@const fileMeta = fileTypeMeta({ originalName: task.name })}
				{@const FileTaskIcon = fileMeta.icon}
				<li class="flex items-center gap-2 rounded-lg bg-white/[0.035] px-2 py-1.5">
					<FileTaskIcon class={cn('size-3.5 shrink-0', fileMeta.tone)} aria-hidden="true" />
					<span class="text-subtext0 min-w-0 flex-1 truncate text-[11px]">{task.name}</span>
					<span
						class={cn(
							'shrink-0 text-[10px] tabular-nums',
							task.status === 'error' ? 'text-red' : 'text-overlay0',
						)}
					>
						{#if task.status === 'error'}
							<MorphText text="Failed" scale={false} />
						{:else if task.status === 'done'}
							<MorphText text="Done" scale={false} />
						{:else if task.status === 'queued'}
							<MorphText text="Queued" scale={false} />
						{:else}
							{task.progress}%
						{/if}
					</span>
					<button
						type="button"
						class="icon-btn size-5"
						aria-label={`Dismiss ${task.name}`}
						onclick={() => gallery.dismissTask(task.id)}
					>
						<X class="size-3" />
					</button>
				</li>
			{/each}
		</ul>
	</div>
{/if}
