<script lang="ts">
	import { CloudUpload, Plus } from '@lucide/svelte';
	import { gallery } from '$lib/realtime/gallery.svelte';
	import { cn } from '$lib/utils';
	import ProgressRing from './ProgressRing.svelte';

	let {
		compact = false,
		kind = 'image',
		sharePassword,
		deleteOnRead = false,
		previewDisabled = false,
		expiresAt,
		maxDownloads,
		disabled = false,
	}: {
		compact?: boolean;
		kind?: 'image' | 'file';
		sharePassword?: string;
		deleteOnRead?: boolean;
		previewDisabled?: boolean;
		expiresAt?: string;
		maxDownloads?: number;
		disabled?: boolean;
	} = $props();

	let input = $state<HTMLInputElement | null>(null);
	let dragging = $state(false);
	const activeCount = $derived(
		gallery.tasks.filter((task) => task.status === 'queued' || task.status === 'uploading').length,
	);

	const copy = $derived(
		kind === 'image'
			? {
					title: 'Drop images here',
					active: 'Drop to upload',
					hint: 'or click to browse · paste from clipboard · PNG, JPEG, GIF, WebP, AVIF',
					accept: 'image/png,image/jpeg,image/gif,image/webp,image/avif',
					aria: 'Choose images to upload',
					browse: 'Choose images',
				}
			: {
					title: 'Drop files here',
					active: 'Drop to host',
					hint: 'or click to browse · any file type · large files resume automatically',
					accept: undefined,
					aria: 'Choose files to upload',
					browse: 'Choose files',
				},
	);

	function pick(): void {
		if (disabled) return;
		input?.click();
	}

	function onChange(event: Event): void {
		const target = event.currentTarget as HTMLInputElement;
		const files = target.files ? Array.from(target.files) : [];
		target.value = '';
		if (disabled || !files.length) return;
		void gallery.uploadFiles(files, kind, {
			password: sharePassword,
			deleteOnRead,
			previewDisabled,
			expiresAt,
			maxDownloads,
		});
	}

	function onDragOver(event: DragEvent): void {
		event.preventDefault();
		event.stopPropagation();
		dragging = true;
	}

	function onDragLeave(event: DragEvent): void {
		event.stopPropagation();
		dragging = false;
	}

	function onDrop(event: DragEvent): void {
		event.preventDefault();
		event.stopPropagation();
		dragging = false;
		if (disabled) return;
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (files.length)
			void gallery.uploadFiles(files, kind, {
				password: sharePassword,
				deleteOnRead,
				previewDisabled,
				expiresAt,
				maxDownloads,
			});
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			pick();
		}
	}
</script>

<div class="w-full">
	<div
		class={cn(
			'group relative flex w-full flex-col items-center justify-center overflow-hidden rounded-[var(--radius-2xl)] border text-center transition-all duration-300 ease-[var(--ease-out-soft)]',
			compact ? 'px-5 py-8' : 'px-6 py-12 sm:py-16',
			disabled
				? 'cursor-not-allowed opacity-60'
				: dragging
					? 'border-mauve/55 bg-mauve/[0.055] scale-[1.004] shadow-[0_0_70px_rgba(201,184,255,0.13)]'
					: 'hover:border-mauve/30 cursor-pointer border-white/[0.075] bg-white/[0.012] hover:bg-white/[0.022]',
		)}
		role="button"
		tabindex={disabled ? -1 : 0}
		aria-label={copy.aria}
		aria-disabled={disabled}
		onclick={pick}
		onkeydown={onKeydown}
		ondragover={onDragOver}
		ondragleave={onDragLeave}
		ondrop={onDrop}
	>
		<div
			class="pointer-events-none absolute inset-0 opacity-40"
			aria-hidden="true"
			style="background-image:radial-gradient(rgba(255,255,255,0.09) 0.6px, transparent 0.6px);background-size:16px 16px;mask-image:radial-gradient(75% 75% at 50% 45%, black, transparent 92%)"
		></div>
		<div
			class="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300"
			class:opacity-100={dragging}
			style="background:radial-gradient(50% 70% at 50% 0%, rgba(201,184,255,.12), transparent 75%)"
			aria-hidden="true"
		></div>
		<div
			class="absolute inset-x-12 top-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"
			aria-hidden="true"
		></div>

		<div
			class={cn(
				'relative grid place-items-center rounded-2xl border transition-all duration-200',
				compact ? 'mb-3 size-11' : 'mb-5 size-16',
				dragging
					? 'border-mauve/35 bg-mauve/12 text-mauve scale-105'
					: 'text-subtext0 group-hover:text-mauve border-white/[0.08] bg-white/[0.045] shadow-[0_10px_30px_-18px_rgba(0,0,0,0.8)]',
			)}
		>
			{#if gallery.isUploading}
				<ProgressRing progress={gallery.uploadProgress} size={compact ? 32 : 44} stroke={3} />
			{:else}
				<CloudUpload class={compact ? 'size-5' : 'size-7'} aria-hidden="true" />
			{/if}
		</div>
		<p
			class={cn(
				'text-text relative font-semibold tracking-[-0.025em]',
				compact ? 'text-sm' : 'text-[17px]',
			)}
		>
			{disabled
				? 'Set a share password'
				: gallery.isUploading
					? kind === 'image'
						? 'Add more images'
						: 'Add more files'
					: dragging
						? copy.active
						: copy.title}
		</p>
		<p class="text-subtext0 relative mt-1.5 max-w-sm text-[11px] leading-5">
			{disabled
				? 'Use a password of at least 8 characters to continue.'
				: gallery.isUploading
					? `${activeCount} ${activeCount === 1 ? 'upload' : 'uploads'} in progress · drop or browse to add more`
					: copy.hint}
		</p>
		{#if !disabled}
			<span
				class="text-text group-hover:border-mauve/25 relative mt-5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.055] px-3 text-[10.5px] font-medium transition-colors group-hover:bg-white/[0.08]"
			>
				<Plus class="size-3" aria-hidden="true" />
				{gallery.isUploading ? 'Add more' : copy.browse}
			</span>
		{/if}
		<input
			bind:this={input}
			type="file"
			accept={copy.accept}
			multiple
			class="sr-only"
			tabindex="-1"
			aria-hidden="true"
			onchange={onChange}
			onclick={(event) => event.stopPropagation()}
		/>
	</div>
</div>
