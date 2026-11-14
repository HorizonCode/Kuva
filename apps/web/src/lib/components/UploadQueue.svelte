<script lang="ts">
	import { Check, Copy, ExternalLink, FileImage, RotateCcw, Settings2, X } from '@lucide/svelte';
	import { formatBytes, type UploadDTO } from '@kuva/shared';
	import { fileTypeMeta } from '#lib/file-icons.ts';
	import { gallery, type UploadTask } from '#lib/realtime/gallery.svelte.ts';
	import { viewerPath } from '#lib/upload-links.ts';
	import { cn } from '#lib/utils.ts';
	import MorphText from '#lib/components/MorphText.svelte';
	import { Progress } from '#lib/components/ui/progress/index.ts';
	import ProgressRing from './ProgressRing.svelte';

	let { onmanageshare }: { onmanageshare?: (upload: UploadDTO) => void } = $props();

	const finishedCount = $derived(
		gallery.tasks.filter((task) => task.status === 'done' || task.status === 'error').length,
	);
	const hasError = $derived(gallery.tasks.some((task) => task.status === 'error'));
	const summary = $derived.by(() => {
		const total = gallery.tasks.length;
		const uploading = gallery.tasks.filter((task) => task.status === 'uploading').length;
		const queued = gallery.tasks.filter((task) => task.status === 'queued').length;
		const done = gallery.tasks.filter((task) => task.status === 'done').length;
		const failed = gallery.tasks.filter((task) => task.status === 'error').length;
		return [
			`${total} ${total === 1 ? 'file' : 'files'}`,
			uploading > 0 ? `${uploading} uploading` : null,
			queued > 0 ? `${queued} queued` : null,
			done > 0 ? `${done} complete` : null,
			failed > 0 ? `${failed} failed` : null,
		]
			.filter(Boolean)
			.join(' · ');
	});

	function currentUpload(task: UploadTask): UploadDTO | null {
		if (!task.result) return null;
		return gallery.uploads.find((upload) => upload.id === task.result?.id) ?? task.result;
	}

	function statusLabel(task: UploadTask): string {
		if (task.status === 'queued') return 'Queued';
		if (task.status === 'uploading') return 'Uploading';
		if (task.status === 'done') return 'Uploaded';
		return 'Failed';
	}

	function statusClass(task: UploadTask): string {
		if (task.status === 'done') return 'border-green/20 bg-green/10 text-green';
		if (task.status === 'error') return 'border-red/20 bg-red/10 text-red';
		if (task.status === 'uploading') return 'border-mauve/20 bg-mauve/10 text-mauve';
		return 'border-white/[0.06] bg-white/[0.04] text-overlay0';
	}

	function copyLink(task: UploadTask): void {
		const upload = currentUpload(task);
		if (upload) void gallery.copyLink(upload.url, 'Upload link copied');
	}
</script>

<section
	class="card mt-4 gap-0 overflow-hidden py-0"
	aria-label="Upload status"
	aria-busy={gallery.isUploading}
>
	<div
		class="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.055] px-4 py-3.5 sm:px-5"
	>
		<div class="flex min-w-0 items-center gap-2.5">
			{#if gallery.isUploading}
				<ProgressRing progress={gallery.uploadProgress} size={30} stroke={2.5} />
			{:else if hasError}
				<span
					class="border-red/20 bg-red/10 text-red grid size-[30px] shrink-0 place-items-center rounded-full border"
				>
					<X class="size-3.5" aria-hidden="true" />
				</span>
			{:else}
				<span
					class="border-green/20 bg-green/10 text-green grid size-[30px] shrink-0 place-items-center rounded-full border"
				>
					<Check class="size-4" aria-hidden="true" />
				</span>
			{/if}
			<div class="min-w-0">
				<h2 class="text-text text-xs font-semibold">Upload queue</h2>
				<p class="text-overlay0 mt-0.5 truncate text-[10px]" aria-live="polite">{summary}</p>
			</div>
		</div>
		{#if finishedCount > 0}
			<button
				type="button"
				class="text-overlay0 hover:text-text text-[10px] font-medium transition-colors"
				onclick={() => gallery.clearFinishedTasks()}
			>
				Clear finished
			</button>
		{/if}
	</div>

	<ul class="max-h-96 divide-y divide-white/[0.055] overflow-y-auto">
		{#each gallery.tasks as task (task.id)}
			{@const upload = currentUpload(task)}
			{@const fileMeta = fileTypeMeta({ originalName: task.name })}
			{@const FileTaskIcon = fileMeta.icon}
			<li class="flex gap-3 px-4 py-3 sm:px-5">
				<div
					class="bg-crust text-overlay0 relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-control-sm)] border border-white/[0.07]"
				>
					{#if upload?.thumbnailUrl}
						<img src={upload.thumbnailUrl} alt="" class="size-full object-cover" />
					{:else if task.kind === 'image'}
						<FileImage class="size-4" aria-hidden="true" />
					{:else}
						<FileTaskIcon class={cn('size-4', fileMeta.tone)} aria-hidden="true" />
					{/if}
				</div>

				<div class="min-w-0 flex-1">
					<div class="flex items-start justify-between gap-2">
						<div class="min-w-0">
							<p class="text-text truncate text-[11px] font-medium">{task.name}</p>
							<p class="text-overlay0 mt-0.5 text-[9.5px]">
								{formatBytes(task.sizeBytes)}
								<span class="px-1">·</span>
								{task.kind === 'image' ? 'Image' : fileMeta.label}
								<span class="px-1">·</span>
								{task.mode === 'resumable' ? 'Resumable' : 'Direct'}
							</p>
						</div>
						<div class="flex shrink-0 items-center gap-1">
							<span
								class={cn(
									'inline-flex h-5 items-center rounded-full border px-1.5 text-[9px] font-medium tabular-nums',
									statusClass(task),
								)}
							>
								<MorphText text={statusLabel(task)} scale={false} />
							</span>
							<button
								type="button"
								class="icon-btn size-6"
								aria-label={`${task.status === 'queued' || task.status === 'uploading' ? 'Cancel' : 'Dismiss'} ${task.name}`}
								onclick={() =>
									task.status === 'queued' || task.status === 'uploading'
										? gallery.cancelTask(task.id)
										: gallery.dismissTask(task.id)}
							>
								<X class="size-3" />
							</button>
						</div>
					</div>

					{#if task.status === 'uploading'}
						<div class="mt-2 flex items-center gap-2">
							<Progress value={task.progress} class="h-1" />
							<span class="text-overlay0 w-8 text-right text-[9px] tabular-nums"
								>{task.progress}%</span
							>
						</div>
						{#if task.mode === 'resumable' && task.uploadedBytes > 0}
							<p class="text-overlay0 mt-1 text-[9px] tabular-nums">
								{formatBytes(task.uploadedBytes)} of {formatBytes(task.sizeBytes)} sent
							</p>
						{/if}
					{:else if task.status === 'queued'}
						<p class="text-overlay0 mt-1.5 text-[9.5px]">Waiting to start…</p>
					{:else if task.status === 'error'}
						<div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
							<p class="text-red text-[10px]">{task.error ?? 'Upload failed.'}</p>
							<button
								type="button"
								class="text-subtext0 hover:text-text inline-flex items-center gap-1 text-[10px] font-medium transition-colors"
								onclick={() => gallery.retryTask(task.id)}
							>
								<RotateCcw class="size-3" aria-hidden="true" />
								Retry
							</button>
						</div>
					{:else if upload}
						<div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
							<button
								type="button"
								class="text-subtext0 hover:text-text inline-flex items-center gap-1 text-[10px] font-medium transition-colors"
								onclick={() => copyLink(task)}
							>
								<Copy class="size-3" aria-hidden="true" />
								Copy link
							</button>
							{#if onmanageshare}
								<button
									type="button"
									class="text-subtext0 hover:text-text inline-flex items-center gap-1 text-[10px] font-medium transition-colors"
									onclick={() => onmanageshare?.(upload)}
								>
									<Settings2 class="size-3" aria-hidden="true" />
									Share settings
								</button>
							{/if}
							<a
								href={viewerPath(upload)}
								class="text-subtext0 hover:text-text inline-flex items-center gap-1 text-[10px] font-medium transition-colors"
							>
								Open
								<ExternalLink class="size-3" aria-hidden="true" />
							</a>
							<span class="text-overlay0 hidden max-w-48 truncate font-mono text-[9px] sm:inline"
								>{upload.url}</span
							>
						</div>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
</section>
