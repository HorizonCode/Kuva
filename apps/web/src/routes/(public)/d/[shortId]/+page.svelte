<script lang="ts">
	import { formatBytes, relativeTime, type PublicFolderFileDTO } from '@kuva/shared';
	import {
		ChevronRight,
		Download,
		File,
		FileText,
		Folder,
		Image as ImageIcon,
		Link2,
		Lock,
	} from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const folder = $derived(data.folder);
	const brand = $derived(data.instance);
	const currentName = $derived(folder.breadcrumbs.at(-1)?.name ?? folder.name);

	function fileIcon(file: PublicFolderFileDTO) {
		if (file.kind === 'image') return ImageIcon;
		if (file.kind === 'text') return FileText;
		if (file.kind === 'link') return Link2;
		return File;
	}
</script>

<svelte:head>
	<title>{currentName} · {brand.name}</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 py-10 sm:py-14">
	<header class="flex flex-col gap-4">
		<div class="flex items-center gap-2 text-[11px] font-medium tracking-[0.16em] uppercase">
			<span class="text-mauve">{brand.name}</span>
			<span class="text-overlay0">/</span>
			<span class="text-overlay0">Shared folder</span>
		</div>
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div>
				<h1 class="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">{currentName}</h1>
				<p class="text-subtext0 mt-1 text-xs">
					Read-only shared folder · {folder.folders.length} folders · {folder.files.length} files
				</p>
			</div>
			{#if folder.expiresAt}
				<span class="text-overlay0 text-[11px]">Expires {relativeTime(folder.expiresAt)}</span>
			{/if}
		</div>
	</header>

	{#if folder.private}
		<section
			class="border-yellow/25 bg-yellow/[0.06] flex items-start gap-3 rounded-xl border px-4 py-3"
		>
			<Lock class="text-yellow mt-0.5 size-4 shrink-0" aria-hidden="true" />
			<div>
				<p class="text-yellow text-xs font-semibold">Private folder</p>
				<p class="text-subtext0 mt-0.5 text-xs">
					Sharing is turned off, so only you can view this page while signed in.
				</p>
			</div>
		</section>
	{/if}

	{#if folder.passwordProtected && folder.locked}
		<section
			class="border-surface1/50 bg-mantle/60 mx-auto mt-8 w-full max-w-sm rounded-2xl border p-6 shadow-[0_24px_70px_-35px_rgba(0,0,0,0.9)]"
		>
			<div class="bg-mauve/10 text-mauve mb-4 grid size-10 place-items-center rounded-xl">
				<Lock class="size-5" aria-hidden="true" />
			</div>
			<h2 class="text-base font-semibold">Protected folder</h2>
			<p class="text-subtext0 mt-1 text-xs leading-5">
				Enter the password to browse and download these files.
			</p>
			<form method="POST" action="?/unlock" class="mt-4 flex flex-col gap-3">
				<div class="flex flex-col gap-1.5">
					<Label for="folder-password" class="text-[11px]">Password</Label>
					<Input
						id="folder-password"
						name="password"
						type="password"
						autocomplete="current-password"
						required
						autofocus
					/>
				</div>
				{#if form?.error}
					<p class="text-red text-xs" role="alert">{form.error}</p>
				{/if}
				<Button type="submit" class="w-full">Unlock folder</Button>
			</form>
		</section>
	{:else}
		{#if folder.breadcrumbs.length > 1}
			<nav class="text-subtext0 flex flex-wrap items-center gap-1 text-xs" aria-label="Folder path">
				{#each folder.breadcrumbs as crumb, index (crumb.id ?? 'root')}
					{#if index > 0}
						<ChevronRight class="text-overlay0 size-3.5" aria-hidden="true" />
					{/if}
					{#if index === folder.breadcrumbs.length - 1}
						<span class="text-text font-medium">{crumb.name}</span>
					{:else}
						<a
							class="hover:text-mauve rounded transition-colors"
							href={crumb.id ? `?folder=${crumb.id}` : `/d/${folder.shortId}`}
						>
							{crumb.name}
						</a>
					{/if}
				{/each}
			</nav>
		{/if}

		{#if folder.folders.length > 0}
			<section class="flex flex-col gap-2">
				<h2 class="text-overlay0 text-[10px] font-semibold tracking-[0.18em] uppercase">Folders</h2>
				<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
					{#each folder.folders as entry (entry.id)}
						<a
							class="border-surface1/45 bg-mantle/50 hover:border-mauve/40 hover:bg-surface0/40 flex items-center gap-3 rounded-xl border px-4 py-3 transition-colors"
							href="?folder={entry.id}"
						>
							<Folder class="text-mauve size-5 shrink-0" aria-hidden="true" />
							<span class="min-w-0 truncate text-sm font-medium">{entry.name}</span>
							<ChevronRight class="text-overlay0 ml-auto size-4 shrink-0" aria-hidden="true" />
						</a>
					{/each}
				</div>
			</section>
		{/if}

		<section class="flex flex-col gap-2">
			<h2 class="text-overlay0 text-[10px] font-semibold tracking-[0.18em] uppercase">Files</h2>
			{#if folder.files.length === 0}
				<div
					class="border-surface1/40 text-subtext0 rounded-xl border border-dashed px-5 py-10 text-center text-sm"
				>
					This folder is empty.
				</div>
			{:else}
				<div
					class="border-surface1/45 bg-mantle/40 divide-surface1/35 divide-y overflow-hidden rounded-xl border"
				>
					{#each folder.files as file (file.id)}
						<div class="hover:bg-surface0/30 flex items-center gap-3 px-4 py-3 transition-colors">
							<div
								class="bg-surface0/50 text-subtext0 grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg"
							>
								{#if file.thumbnailUrl}
									<img
										src={file.thumbnailUrl}
										alt=""
										class="size-full object-cover"
										loading="lazy"
										decoding="async"
									/>
								{:else}
									{@const Icon = fileIcon(file)}
									<Icon class="size-5" aria-hidden="true" />
								{/if}
							</div>
							<div class="min-w-0 flex-1">
								<a
									href={file.targetUrl ?? file.rawUrl}
									target={file.kind === 'link' ? '_blank' : undefined}
									rel={file.kind === 'link' ? 'noreferrer' : undefined}
									class="hover:text-mauve block truncate text-sm font-medium transition-colors"
								>
									{file.name}
								</a>
								<p class="text-overlay0 mt-0.5 text-[10px]">
									{file.kind === 'link' ? 'Link' : formatBytes(file.sizeBytes)}
									{#if file.width && file.height}
										· {file.width}×{file.height}
									{/if}
								</p>
							</div>
							{#if file.kind !== 'link'}
								<a
									class="text-subtext0 hover:text-text hover:bg-surface1/60 grid size-8 shrink-0 place-items-center rounded-lg transition-colors"
									href={file.rawUrl}
									aria-label={`Download ${file.name}`}
									title="Download"
								>
									<Download class="size-4" aria-hidden="true" />
								</a>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</section>
	{/if}

	<footer class="text-overlay0 mt-4 text-center text-[10px]">
		Shared privately with {brand.name}. Files are read-only.
	</footer>
</main>
