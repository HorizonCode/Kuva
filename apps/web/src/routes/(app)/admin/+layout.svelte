<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		Activity,
		LayoutDashboard,
		Palette,
		Server,
		ShieldAlert,
		Ticket,
		Users,
	} from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { auth } from '$lib/auth.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { Button as UiButton } from '$lib/components/ui/button';
	import { admin } from '$lib/realtime/admin.svelte';
	import { instance } from '$lib/instance.svelte';

	let { children }: { children: Snippet } = $props();

	const pathname = $derived(page.url.pathname);
	const activeInviteCount = $derived(
		admin.invitationsLoaded
			? admin.invitations.filter((invitation) => invitation.status === 'active').length
			: null,
	);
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
			count: admin.activityLoaded ? admin.activityTotal : null,
		},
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
					: pathname === '/admin/system'
						? 'System · Admin'
						: 'Admin',
	);

	function isActive(href: string): boolean {
		return href === '/admin'
			? pathname === '/admin'
			: pathname === href || pathname.startsWith(`${href}/`);
	}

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
				This area is only available to {instance.settings.name} administrators. Ask an admin if
				you need access.
			</p>
			<UiButton variant="secondary" href="/gallery" class="mt-5">Back to gallery</UiButton>
		</div>
	</div>
{:else}
	<div>
		<PageHeader
			eyebrow="Administration"
			title="Admin"
			description="Branding, accounts, invitations, activity and live system health."
		/>

		<nav class="segmented max-w-full overflow-x-auto" aria-label="Admin sections">
			{#each sections as section (section.href)}
				{@const Icon = section.icon}
				{@const active = isActive(section.href)}
				<a
					href={section.href}
					class="segment"
					data-active={active}
					aria-current={active ? 'page' : undefined}
				>
					<Icon class="size-3.5" aria-hidden="true" />
					{section.label}
					{#if section.count !== null}
						<span class="segment-count">{section.count}</span>
					{/if}
				</a>
			{/each}
		</nav>

		<div class="mt-7">
			{@render children()}
		</div>
	</div>
{/if}
