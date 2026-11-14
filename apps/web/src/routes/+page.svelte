<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import {
		ArrowRight,
		Check,
		Clock,
		CloudUpload,
		Copy,
		File,
		HardDrive,
		Image as ImageIcon,
		KeyRound,
		Link2,
		Lock,
		ShieldCheck,
		Ticket,
		Type,
		Zap,
	} from '@lucide/svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import Logo from '#lib/components/Logo.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { instance } from '#lib/instance.svelte.ts';

	let needsSetup = $state(false);
	const brand = $derived(instance.settings);
	const socialImage = $derived(`${brand.publicUrl ?? page.url.origin}/og-card.png`);
	let startHref = $derived(auth.signedIn ? '/files' : needsSetup ? '/setup' : '/login');
	let actionLabel = $derived(
		auth.signedIn ? 'Open your files' : needsSetup ? 'Set up this instance' : 'Sign in to upload',
	);

	onMount(() => {
		void (async () => {
			const user = await auth.init();
			if (!user) needsSetup = await auth.needsSetup();
		})();
	});

	const contentTypes = [
		{ icon: ImageIcon, label: 'Images' },
		{ icon: File, label: 'Files' },
		{ icon: Type, label: 'Text' },
		{ icon: Link2, label: 'Links' },
	];

	const features = [
		{
			icon: Link2,
			title: 'One link, four formats',
			description: 'Images, files, text and links all come back as one clean share URL.',
		},
		{
			icon: HardDrive,
			title: 'Independent by default',
			description: 'The captcha, storage, database and realtime all run here. Nothing phones home.',
		},
		{
			icon: KeyRound,
			title: 'Rules that stick',
			description: 'Add a password, make a share one-time, or let it expire on schedule.',
		},
		{
			icon: Zap,
			title: 'Desktop-ready',
			description: 'Generate ShareX and XerahS uploaders and send files without opening a tab.',
		},
	];

	const safeguards = $derived([
		{
			icon: Lock,
			title: 'Password protection',
			description:
				'Encrypt a file, image, paste or link at rest until the right password opens it.',
		},
		{
			icon: Ticket,
			title: 'One-time links',
			description: 'The first read consumes the share. After that, the link is gone for good.',
		},
		{
			icon: Clock,
			title: 'Automatic expiry',
			description: `Pick a date, and ${brand.name} stops serving the share and cleans it up for you.`,
		},
	]);
</script>

<svelte:head>
	<title>{brand.name} — {brand.headline} {brand.headlineAccent}</title>
	<meta name="description" content={brand.description} />
	<meta property="og:title" content={`${brand.name} — ${brand.headline} ${brand.headlineAccent}`} />
	<meta property="og:description" content={brand.description} />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content={brand.name} />
	<meta property="og:image" content={socialImage} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content={`${brand.name} — ${brand.headline} ${brand.headlineAccent}`}
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:image" content={socialImage} />
	<meta name="theme-color" content={brand.backgroundColor} />
</svelte:head>

<div class="relative flex min-h-screen flex-col overflow-x-clip">
	<header class="glass border-surface1/30 border-b bg-none!">
		<div
			class="mx-auto flex h-16 w-full max-w-[1480px] items-center justify-between px-4 sm:px-6 lg:px-8"
		>
			<Logo size={30} />
			<UiButton href={startHref} size="sm">
				{auth.signedIn ? 'Open files' : needsSetup ? 'Set up instance' : 'Sign in'}
				<ArrowRight class="size-3.5" aria-hidden="true" />
			</UiButton>
		</div>
	</header>

	<main id="main" class="flex-1">
		<section class="relative w-full overflow-hidden py-20 sm:py-24">
			<div
				class="pointer-events-none absolute inset-0 -z-10"
				style="background:radial-gradient(58% 52% at 50% 0%, color-mix(in srgb, var(--mauve) 13%, transparent), transparent 72%)"
			></div>
			<div
				class="pointer-events-none absolute inset-0 -z-10 opacity-[0.16]"
				style="background-image:linear-gradient(rgba(205,214,244,.12) 1px, transparent 1px), linear-gradient(90deg, rgba(205,214,244,.12) 1px, transparent 1px); background-size:64px 64px; mask-image:radial-gradient(52% 52% at 50% 30%, black, transparent)"
			></div>

			<div class="mx-auto max-w-2xl px-4 text-center sm:px-6">
				<h1 class="heading text-[clamp(2.7rem,6.6vw,4.6rem)]">
					{brand.headline}
					<br />
					<span class="text-mauve">{brand.headlineAccent}</span>
				</h1>
				<p class="text-subtext0 mx-auto mt-6 max-w-lg text-[15px] leading-7">
					{brand.description}
				</p>
				<div class="mt-9 flex flex-wrap items-center justify-center gap-3">
					<UiButton href={startHref} class="h-11 px-5">
						{actionLabel}
						<ArrowRight class="size-4" aria-hidden="true" />
					</UiButton>
					{#if !auth.loading && !auth.signedIn && !needsSetup}
						<UiButton variant="secondary" href="/register" class="h-11 px-5">
							<Ticket class="text-mauve size-4" aria-hidden="true" />
							Have an Invite Code?
						</UiButton>
					{/if}
					{#if auth.signedIn}
						<UiButton variant="secondary" href="/settings#sharex" class="h-11 px-5">
							<CloudUpload class="text-mauve size-4" aria-hidden="true" />
							Uploader setup
						</UiButton>
					{/if}
				</div>
				<ul class="mt-12 flex flex-wrap items-center justify-center gap-2.5">
					{#each contentTypes as type (type.label)}
						{@const Icon = type.icon}
						<li
							class="border-surface1/45 bg-surface0/35 text-subtext0 inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[11px] font-medium"
						>
							<Icon class="text-mauve size-3.5" aria-hidden="true" />
							{type.label}
						</li>
					{/each}
				</ul>
			</div>
		</section>

		<section id="features" class="border-surface1/25 border-t" aria-labelledby="features-heading">
			<div class="mx-auto w-full max-w-[1480px] px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
				<div class="grid gap-5 lg:grid-cols-[0.85fr_1.15fr] lg:items-end">
					<div>
						<p class="eyebrow">Built for the small things</p>
						<h2
							id="features-heading"
							class="heading mt-3 max-w-md text-[clamp(1.9rem,3.6vw,2.6rem)]"
						>
							A quieter way to send a link.
						</h2>
					</div>
					<p class="text-subtext0 max-w-lg text-sm leading-6 lg:justify-self-end">
						No feed, no follower count, no folder tree to maintain. Drop something in, copy the
						link, and get back to what you were doing.
					</p>
				</div>

				<div class="stagger-grid mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					{#each features as feature (feature.title)}
						{@const Icon = feature.icon}
						<article class="card card-lift p-5">
							<span
								class="border-surface1/50 bg-surface0/60 text-mauve grid size-9 place-items-center rounded-xl border"
							>
								<Icon class="size-4" aria-hidden="true" />
							</span>
							<h3 class="mt-5 text-[13.5px] font-semibold tracking-[-0.01em]">
								{feature.title}
							</h3>
							<p class="text-subtext0 mt-2 text-[12.5px] leading-5">
								{feature.description}
							</p>
						</article>
					{/each}
				</div>
			</div>
		</section>

		<section
			id="privacy"
			class="border-surface1/25 bg-mantle/25 border-y"
			aria-labelledby="privacy-heading"
		>
			<div
				class="mx-auto grid w-full max-w-[1480px] gap-12 px-4 py-16 sm:px-6 sm:py-20 lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-16 lg:px-8"
			>
				<div>
					<p class="eyebrow">Private by design</p>
					<h2 id="privacy-heading" class="heading mt-3 max-w-md text-[clamp(1.9rem,3.6vw,2.6rem)]">
						A link that knows its limits.
					</h2>
					<p class="text-subtext0 mt-5 max-w-md text-sm leading-6">
						Keep a share open, or give it rules. Passwords, one-time reads and expiry are built in —
						and recipients never need an account.
					</p>

					<ul class="mt-8 space-y-5">
						{#each safeguards as safeguard (safeguard.title)}
							{@const Icon = safeguard.icon}
							<li class="flex gap-3.5">
								<span
									class="border-surface1/50 bg-surface0/55 text-mauve grid size-8 flex-none place-items-center rounded-lg border"
								>
									<Icon class="size-3.5" aria-hidden="true" />
								</span>
								<div>
									<h3 class="text-[13px] font-medium">{safeguard.title}</h3>
									<p class="text-subtext0 mt-1 text-[12px] leading-5">
										{safeguard.description}
									</p>
								</div>
							</li>
						{/each}
					</ul>
				</div>

				<div class="hero-panel relative p-2 sm:p-3" aria-hidden="true">
					<div
						class="bg-crust/70 border-surface1/50 overflow-hidden rounded-[var(--radius-xl)] border"
					>
						<div
							class="border-surface1/40 flex items-center justify-between gap-3 border-b px-4 py-3"
						>
							<div class="flex gap-1.5">
								<span class="bg-surface2 size-1.5 rounded-full"></span>
								<span class="bg-surface2 size-1.5 rounded-full"></span>
								<span class="bg-surface2 size-1.5 rounded-full"></span>
							</div>
							<span class="text-overlay0 text-[9px] font-semibold tracking-[0.16em]">
								SHARED PRIVATELY
							</span>
						</div>

						<div class="p-5">
							<div class="flex items-center gap-3">
								<div
									class="border-mauve/15 bg-mauve/10 grid size-12 flex-none place-items-center rounded-2xl border"
								>
									<ImageIcon class="text-mauve size-5" />
								</div>
								<div class="min-w-0">
									<p class="text-text truncate text-[13px] font-medium">launch-notes.png</p>
									<p class="text-overlay0 mt-1 text-[10.5px]">PNG · 2.4 MB</p>
								</div>
								<span
									class="border-green/20 bg-green/10 text-green ml-auto grid size-6 flex-none place-items-center rounded-full border"
								>
									<Check class="size-3" strokeWidth={2.5} />
								</span>
							</div>

							<div
								class="border-surface1/60 bg-surface0/40 mt-5 flex items-center gap-2.5 rounded-xl border px-3.5 py-3"
							>
								<Link2 class="text-overlay0 size-3.5 flex-none" />
								<span class="text-subtext0 truncate font-mono text-[11px]">
									kuva.local/i/a7Kp2mQ
								</span>
								<Copy class="text-mauve ml-auto size-3.5 flex-none" />
							</div>

							<div class="mt-4 flex flex-wrap gap-2">
								<span
									class="border-surface1/50 bg-surface0/45 text-subtext0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9.5px]"
								>
									<Lock class="text-mauve size-3" />
									Password protected
								</span>
								<span
									class="border-surface1/50 bg-surface0/45 text-subtext0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9.5px]"
								>
									<Clock class="text-mauve size-3" />
									Expires in 7 days
								</span>
							</div>
						</div>

						<div
							class="border-surface1/40 text-overlay0 flex items-center justify-between gap-3 border-t px-5 py-3 text-[9.5px]"
						>
							<span>Only people with the link</span>
							<span class="inline-flex items-center gap-1.5">
								<ShieldCheck class="size-3" />
								No public feed
							</span>
						</div>
					</div>
				</div>
			</div>
		</section>

		<section class="mx-auto w-full max-w-[1480px] px-4 pt-4 pb-16 sm:px-6 sm:pb-20 lg:px-8">
			<div class="hero-panel relative overflow-hidden px-6 py-8 sm:px-8 sm:py-9">
				<div
					class="bg-mauve/10 pointer-events-none absolute -top-28 -right-16 size-64 rounded-full blur-3xl"
				></div>
				<div class="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<p class="eyebrow">One less thing to think about</p>
						<h2 class="heading mt-2 text-[clamp(1.6rem,3.4vw,2.15rem)]">
							Give the next link a home.
						</h2>
						<p class="text-subtext0 mt-2 max-w-md text-[13px] leading-6">
							Everything stays on this instance. The link goes wherever you need it.
						</p>
					</div>
					<div class="flex flex-none flex-wrap gap-2.5">
						<UiButton href={startHref} class="h-10 px-4">
							{actionLabel}
							<ArrowRight class="size-3.5" aria-hidden="true" />
						</UiButton>
						{#if !auth.loading && !auth.signedIn && !needsSetup}
							<UiButton variant="secondary" href="/register" class="h-10 px-4">
								<Ticket class="text-mauve size-3.5" aria-hidden="true" />
								Invite code
							</UiButton>
						{/if}
						{#if auth.signedIn}
							<UiButton variant="secondary" href="/settings#sharex" class="h-10 px-4">
								<CloudUpload class="text-mauve size-3.5" aria-hidden="true" />
								Uploader setup
							</UiButton>
						{/if}
					</div>
				</div>
			</div>
		</section>
	</main>

	<footer class="border-surface1/25 border-t">
		<div
			class="mx-auto flex w-full max-w-[1480px] flex-col items-center justify-between gap-3 px-4 py-6 sm:flex-row sm:px-6 lg:px-8"
		>
			<Logo size={22} />
			<p class="text-overlay0 text-[10px]">{brand.footerText}</p>
		</div>
	</footer>
</div>
