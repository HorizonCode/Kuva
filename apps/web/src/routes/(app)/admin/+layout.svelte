<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		Activity,
		AlertTriangle,
		ArrowRight,
		HardDrive,
		LayoutDashboard,
		Palette,
		Server,
		ShieldAlert,
		ShieldCheck,
		Ticket,
		Users,
	} from '@lucide/svelte';
	import { formatBytes, relativeTime } from '@kuva/shared';
	import type { Snippet } from 'svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import MorphText from '#lib/components/MorphText.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { instance } from '#lib/instance.svelte.ts';

	let { children }: { children: Snippet } = $props();

	let sectionNav = $state<HTMLElement | null>(null);
	const pathname = $derived(page.url.pathname);
	const activeInviteCount = $derived(
		admin.invitationsLoaded
			? admin.invitations.filter((invitation) => invitation.status === 'active').length
			: null,
	);
	const smartFailure = $derived.by(() => {
		const smart = admin.system?.smart;
		return smart?.status === 'failing' ? smart : null;
	});
	const diskWarning = $derived.by(() => {
		const disk = admin.system?.disk;
		const threshold = admin.system?.lowSpaceThresholdPercent ?? 90;
		return disk && disk.usedPercent >= threshold ? { disk, threshold } : null;
	});
	const sections = $derived([
		{ href: '/admin', label: 'Overview', icon: LayoutDashboard, count: null },
		{
			href: '/admin/users',
			label: 'Users',
			icon: Users,
			count: admin.loaded ? admin.users.length : null,
		},
		{ href: '/admin/invitations', label: 'Invitations', icon: Ticket, count: activeInviteCount },
		{ href: '/admin/instance', label: 'Instance', icon: Palette, count: null },
		{
			href: '/admin/activity',
			label: 'Activity',
			icon: Activity,
			count: admin.activityLoaded ? admin.activityActiveTotal : null,
		},
		{ href: '/admin/security', label: 'Security', icon: ShieldCheck, count: null },
		{ href: '/admin/system', label: 'System', icon: Server, count: null },
	]);
	const title = $derived(
		pathname === '/admin/users'
			? 'Users · Admin'
			: pathname === '/admin/invitations'
				? 'Invitations · Admin'
				: pathname === '/admin/instance'
					? 'Instance · Admin'
					: pathname === '/admin/activity'
						? 'Activity · Admin'
						: pathname === '/admin/security'
							? 'Security · Admin'
							: pathname === '/admin/system'
								? 'System · Admin'
								: 'Admin',
	);

	function isActive(href: string): boolean {
		return href === '/admin'
			? pathname === '/admin'
			: pathname === href || pathname.startsWith(`${href}/`);
	}

	$effect(() => {
		const nav = sectionNav;
		if (!nav) return;

		const revealActive = () => {
			if (nav.scrollWidth <= nav.clientWidth) return;
			const active = [...nav.querySelectorAll<HTMLAnchorElement>('a')].find((link) =>
				isActive(link.getAttribute('href') ?? ''),
			);
			if (!active) return;

			const navRect = nav.getBoundingClientRect();
			const activeRect = active.getBoundingClientRect();
			if (activeRect.left >= navRect.left && activeRect.right <= navRect.right) return;

			nav.scrollLeft +=
				activeRect.left < navRect.left
					? activeRect.left - navRect.left - 8
					: activeRect.right - navRect.right + 8;
		};

		revealActive();
		const observer = new ResizeObserver(revealActive);
		observer.observe(nav);
		nav.querySelectorAll('a').forEach((link) => observer.observe(link));
		return () => observer.disconnect();
	});

	onMount(() => {
		if (auth.isAdmin) {
			void admin.load();
			void admin.loadInvitations();
			void admin.loadActivity();
			void admin.loadSystem();
		}
	});
</script>

<svelte:head>
	<title>{title} · {instance.settings.name}</title>
	<meta
		name="description"
		content={`${instance.settings.name} administration: branding, users, invitations, quotas and live system health.`}
	/>
</svelte:head>

{#if !auth.isAdmin}
	<div class="mx-auto max-w-lg py-16">
		<div class="card flex flex-col items-center px-6 py-14 text-center">
			<div class="bg-red/8 text-red mb-4 grid size-12 place-items-center rounded-2xl">
				<ShieldAlert class="size-5" aria-hidden="true" />
			</div>
			<h1 class="text-lg font-semibold">Administrator access required</h1>
			<p class="text-subtext0 mt-1.5 text-[12px] leading-5">
				This area is only available to {instance.settings.name} administrators. Ask an admin if you need
				access.
			</p>
			<UiButton variant="secondary" href="/files" class="mt-5">Back to files</UiButton>
		</div>
	</div>
{:else}
	<div>
		<PageHeader
			eyebrow="Administration"
			title="Admin"
			description="Branding, accounts, invitations, activity and live system health."
		/>

		<nav
			bind:this={sectionNav}
			class="segmented hide-scrollbar flex max-w-full overflow-x-auto"
			aria-label="Admin sections"
		>
			{#each sections as section (section.href)}
				{@const Icon = section.icon}
				{@const active = isActive(section.href)}
				<a
					href={section.href}
					class="segment min-w-max flex-1"
					data-active={active}
					aria-current={active ? 'page' : undefined}
				>
					<Icon class="size-3.5" aria-hidden="true" />
					{section.label}
					{#if section.count !== null}
						<span class="segment-count"><MorphText text={String(section.count)} /></span>
					{/if}
				</a>
			{/each}
		</nav>

		{#if smartFailure}
			<div
				role="alert"
				class="border-red/25 bg-red/[0.055] mt-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
			>
				<div class="flex items-start gap-3">
					<span
						class="border-red/20 bg-red/10 text-red grid size-8 shrink-0 place-items-center rounded-xl border"
					>
						<AlertTriangle class="size-4" aria-hidden="true" />
					</span>
					<div>
						<p class="text-red text-[12px] font-semibold">Uploads drive SMART failure</p>
						<p class="text-subtext0 mt-1 max-w-2xl text-[10.5px] leading-5">
							{smartFailure.model ?? smartFailure.device ?? 'The uploads drive'} reported a failing status
							{relativeTime(smartFailure.checkedAt)}. Back up uploads and replace the drive.
						</p>
					</div>
				</div>
				<a
					href="/admin/system"
					class="text-red inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-medium transition-opacity hover:opacity-80"
				>
					View storage
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>
		{/if}

		{#if diskWarning}
			<div
				role="alert"
				class="border-yellow/25 bg-yellow/[0.055] mt-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
			>
				<div class="flex items-start gap-3">
					<span
						class="border-yellow/20 bg-yellow/10 text-yellow grid size-8 shrink-0 place-items-center rounded-xl border"
					>
						<HardDrive class="size-4" aria-hidden="true" />
					</span>
					<div class="min-w-0">
						<p class="text-yellow text-[12px] font-semibold">
							Uploads volume is running low on space
						</p>
						<p class="text-subtext0 mt-1 max-w-2xl text-[10.5px] leading-5">
							{formatBytes(diskWarning.disk.availableBytes)} free on {diskWarning.disk.path}
							({Math.round(diskWarning.disk.usedPercent)}% used). This is at or above the configured {diskWarning.threshold}%
							warning threshold. New uploads may fail.
						</p>
					</div>
				</div>
				<a
					href="/admin/system"
					class="text-yellow inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-medium transition-opacity hover:opacity-80"
				>
					Storage details
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>
		{/if}

		<div class="mt-7">
			{@render children()}
		</div>
	</div>
{/if}
