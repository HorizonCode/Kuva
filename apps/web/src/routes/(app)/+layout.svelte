<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import { BookOpen, FolderOpen, LogOut, Settings, Shield, Upload } from '@lucide/svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import Logo from '#lib/components/Logo.svelte';
	import QuotaBar from '#lib/components/QuotaBar.svelte';
	import UploadOverlay from '#lib/components/UploadOverlay.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { apiDocsUrl } from '#lib/api.ts';
	import { gallery } from '#lib/realtime/gallery.svelte.ts';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { startRealtime, stopRealtime } from '#lib/realtime/start.ts';
	import { cn } from '#lib/utils.ts';
	import { instance } from '#lib/instance.svelte.ts';

	let { children }: { children: Snippet } = $props();
	let ready = $state(false);
	let redirecting = $state(false);
	let signingOut = $state(false);
	let pathname = $derived(page.url.pathname);

	const navItems = $derived([
		{ href: '/files', label: 'Files', icon: FolderOpen },
		{ href: '/upload', label: 'Upload', icon: Upload },
		{ href: '/settings', label: 'Settings', icon: Settings },
		...(auth.isAdmin ? [{ href: '/admin', label: 'Admin', icon: Shield }] : []),
	]);

	const mobileItems = $derived(navItems);

	function isActive(href: string): boolean {
		return pathname === href || pathname.startsWith(`${href}/`);
	}

	function initials(username: string): string {
		return username.slice(0, 2).toUpperCase();
	}

	onMount(() => {
		void (async () => {
			const user = await auth.init();
			if (!user) {
				redirecting = true;
				const next = `${window.location.pathname}${window.location.search}`;
				await goto(`/login?next=${encodeURIComponent(next)}`, { replace: true });
				return;
			}
			if (user.mustChangePassword) {
				redirecting = true;
				await goto('/change-password', { replace: true });
				return;
			}
			startRealtime();
			await gallery.load();
			if (auth.isAdmin) void admin.load();
			ready = true;
		})();
	});

	$effect(() => {
		if (!auth.initialized || redirecting) return;
		if (auth.user?.mustChangePassword) {
			redirecting = true;
			stopRealtime();
			void goto('/change-password', { replace: true });
			return;
		}
		if (ready && !auth.user) {
			redirecting = true;
			void goto('/login', { replace: true });
		}
	});

	onDestroy(() => {
		stopRealtime();
	});

	async function signOut(): Promise<void> {
		signingOut = true;
		try {
			stopRealtime();
			await auth.logout();
		} finally {
			signingOut = false;
		}
	}
</script>

<svelte:head>
	<title>{instance.settings.name}</title>
</svelte:head>

{#if redirecting && !ready}
	<div
		class="bg-page grid min-h-screen place-items-center"
		aria-busy="true"
		aria-label="Redirecting"
	>
		<Logo href={null} size={34} showWordmark={false} />
	</div>
{:else}
	<div class="min-h-screen">
		<aside
			class="vt-sidebar glass fixed inset-y-0 left-0 z-40 hidden w-[224px] flex-col border-x-0 border-t-0 border-r border-b-0 border-white/[0.055] lg:flex"
			aria-label="Primary"
		>
			<div class="flex h-16 items-center px-4">
				<Logo href="/files" size={26} />
			</div>

			<nav class="flex-1 overflow-y-auto px-3 pt-3" aria-label="Main navigation">
				<p class="text-overlay0 mb-2 px-3 text-[9px] font-semibold tracking-[0.14em] uppercase">
					Workspace
				</p>
				<ul class="space-y-1">
					{#each navItems as item (item.href)}
						{@const Icon = item.icon}
						<li>
							<a
								href={item.href}
								class={cn(
									'group flex items-center gap-2.5 rounded-[var(--radius-control-lg)] border border-transparent px-2.5 py-2.5 text-[12px] font-medium transition-all duration-200',
									isActive(item.href)
										? 'text-text border-white/[0.055] bg-white/[0.07] shadow-[0_1px_0_rgba(255,255,255,0.04)_inset]'
										: 'text-subtext0 hover:text-text hover:bg-white/[0.035]',
								)}
								aria-current={isActive(item.href) ? 'page' : undefined}
							>
								<Icon
									class={cn(
										'size-4 transition-colors',
										isActive(item.href) ? 'text-mauve' : 'text-overlay0 group-hover:text-subtext0',
									)}
									aria-hidden="true"
								/>
								{item.label}
								{#if isActive(item.href)}
									<span
										class="bg-mauve/80 ml-auto size-1.5 rounded-full shadow-[0_0_8px_rgba(201,184,255,0.6)]"
										aria-hidden="true"
									></span>
								{/if}
							</a>
						</li>
					{/each}
				</ul>

				<div class="my-4 h-px bg-white/[0.06]"></div>
				<a
					href={apiDocsUrl()}
					target="_blank"
					rel="noreferrer"
					class="group text-subtext0 hover:text-text flex items-center gap-2.5 rounded-[var(--radius-control-lg)] px-2.5 py-2.5 text-[12px] font-medium transition-colors hover:bg-white/[0.035]"
				>
					<BookOpen class="text-overlay0 group-hover:text-subtext0 size-4" aria-hidden="true" />
					API docs
					<span class="text-overlay0 ml-auto text-[10px]">↗</span>
				</a>
			</nav>

			<div class="px-3 pb-4">
				<div class="rounded-2xl border border-white/[0.055] bg-white/[0.025] p-3.5">
					<QuotaBar quota={gallery.quota} compact />
				</div>

				{#if auth.user}
					<div class="mt-2 flex items-center gap-2.5 rounded-xl p-2">
						<div
							class="text-text grid size-9 shrink-0 place-items-center rounded-full border border-white/[0.08] bg-white/[0.065] text-[11px] font-semibold"
							aria-hidden="true"
						>
							{initials(auth.user.username)}
						</div>
						<div class="min-w-0 flex-1">
							<p class="text-text truncate text-xs font-semibold">{auth.user.username}</p>
							<p class="text-overlay0 text-[10px] capitalize">
								{auth.user.role === 'admin' ? 'Administrator' : 'Member'}
							</p>
						</div>
						<UiButton
							variant="ghost"
							size="icon-sm"
							class="size-8"
							title="Sign out"
							aria-label="Sign out"
							disabled={signingOut}
							onclick={signOut}
						>
							<LogOut class="size-4" />
						</UiButton>
					</div>
				{/if}
			</div>
		</aside>

		<header
			class="vt-mobile-header glass sticky top-0 z-30 flex h-14 items-center justify-between border-x-0 border-t-0 border-b border-white/[0.055] px-4 lg:hidden"
		>
			<Logo href="/files" size={28} />
			<div class="flex items-center gap-3">
				{#if auth.user}
					<UiButton
						variant="ghost"
						size="icon-sm"
						class="size-8"
						aria-label="Sign out"
						title="Sign out"
						disabled={signingOut}
						onclick={signOut}
					>
						<LogOut class="size-4" />
					</UiButton>
				{/if}
			</div>
		</header>

		<main id="main" class="min-h-screen pb-28 lg:pb-8 lg:pl-[224px]">
			{#if ready}
				<div class="page-enter mx-auto w-full max-w-[1480px] px-4 py-7 sm:px-6 lg:px-8 lg:py-8">
					{@render children()}
				</div>
			{:else}
				<div class="mx-auto w-full max-w-[1480px] px-4 py-8 sm:px-6 lg:px-8" aria-busy="true">
					<div class="mb-9 space-y-3">
						<div class="skeleton h-2.5 w-24 rounded"></div>
						<div class="skeleton h-12 w-64 rounded-2xl"></div>
						<div class="skeleton h-3 w-80 rounded"></div>
					</div>
					{#if pathname === '/files' || pathname.startsWith('/files/')}
						<div class="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
							<aside class="hidden lg:block">
								<div class="border-surface1/45 bg-mantle/45 rounded-xl border p-2">
									<div class="skeleton h-8 w-full rounded-lg"></div>
									<div class="skeleton h-8 w-full rounded-lg"></div>
									<div class="bg-surface1/40 my-1 h-px"></div>
									<div class="skeleton h-8 w-full rounded-lg"></div>
								</div>
							</aside>
							<div class="min-w-0">
								<div class="flex items-center justify-between gap-3">
									<div class="skeleton h-4 w-40 rounded"></div>
									<div class="skeleton h-8 w-28 rounded-lg"></div>
								</div>
								<div class="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
									<div class="skeleton h-9 flex-1 rounded-lg"></div>
									<div class="flex gap-2">
										<div class="skeleton h-9 w-32 rounded-lg"></div>
										<div class="skeleton h-9 w-32 rounded-lg"></div>
									</div>
								</div>
								<div class="border-surface1/45 bg-mantle/35 mt-3 overflow-hidden rounded-xl border">
									<div
										class="hidden grid-cols-[16px_minmax(0,1fr)_110px_150px_72px] gap-3 border-b border-white/[0.06] px-4 py-2.5 sm:grid"
									>
										<div class="skeleton size-4 rounded"></div>
										<div class="skeleton h-2.5 w-12 rounded"></div>
										<div class="skeleton h-2.5 w-8 rounded"></div>
										<div class="skeleton h-2.5 w-14 rounded"></div>
										<div class="skeleton ml-auto h-2.5 w-12 rounded"></div>
									</div>
									{#each Array(8) as _, index (index)}
										<div
											class="flex items-center gap-3 border-b border-white/[0.045] px-3 py-3 last:border-0 sm:px-4"
										>
											<div class="skeleton size-4 shrink-0 rounded"></div>
											<div class="skeleton size-9 shrink-0 rounded-lg"></div>
											<div class="min-w-0 flex-1 space-y-1.5">
												<div class="skeleton h-3 w-2/5 rounded"></div>
												<div class="skeleton h-2.5 w-1/4 rounded"></div>
											</div>
											<div class="skeleton hidden h-2.5 w-14 shrink-0 rounded sm:block"></div>
											<div class="skeleton hidden h-2.5 w-24 shrink-0 rounded sm:block"></div>
											<div class="skeleton size-8 shrink-0 rounded-lg"></div>
										</div>
									{/each}
								</div>
							</div>
						</div>
					{:else}
						<div class="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
							{#each Array(8) as _, index (index)}
								<div class="card overflow-hidden">
									<div class="skeleton aspect-[4/3] w-full"></div>
									<div class="space-y-2 p-3.5">
										<div class="skeleton h-3 w-3/4 rounded"></div>
										<div class="skeleton h-2.5 w-1/2 rounded"></div>
									</div>
								</div>
							{/each}
						</div>
					{/if}
				</div>
			{/if}
		</main>

		{#if ready}
			<nav
				class="vt-mobile-nav glass fixed inset-x-3 bottom-3 z-40 flex rounded-[var(--radius-2xl)] p-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] shadow-[0_20px_60px_rgba(0,0,0,0.5)] lg:hidden"
				aria-label="Mobile navigation"
			>
				{#each mobileItems as item (item.href)}
					{@const Icon = item.icon}
					<a
						href={item.href}
						class={cn(
							'flex min-h-14 flex-1 flex-col items-center justify-center gap-1 rounded-[var(--radius-xl)] text-[9.5px] font-medium transition-all duration-200',
							isActive(item.href)
								? 'text-text bg-white/[0.07]'
								: 'text-overlay0 hover:text-subtext0 hover:bg-white/[0.035]',
						)}
						aria-current={isActive(item.href) ? 'page' : undefined}
					>
						<Icon
							class={cn('size-[19px]', isActive(item.href) && 'text-mauve')}
							aria-hidden="true"
						/>
						{item.label}
					</a>
				{/each}
			</nav>
		{/if}

		{#if ready}
			<UploadOverlay showProgress={pathname !== '/upload'} />
		{/if}

		<p class="sr-only" aria-live="polite" aria-atomic="true">{gallery.liveAnnouncement}</p>
	</div>
{/if}
