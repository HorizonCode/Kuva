<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import { Loader2, Search } from '@lucide/svelte';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger,
	} from '#lib/components/ui/select/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import { instanceFontStack } from '#lib/instance.svelte.ts';

	type Target = 'normal' | 'mono';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	let target = $state<Target>('normal');
	let query = $state('');
	let results = $state<{ id: string; family: string }[]>([]);
	let searching = $state(false);
	let searched = $state(false);
	let importing = $state<string | null>(null);
	let error = $state<string | null>(null);
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let searchRequest = 0;
	let previewFaces = new Map<string, FontFace>();
	let previewGeneration = 0;

	const isMono = $derived(target === 'mono');
	const customFont = $derived(isMono ? settings.customMonoFont : settings.customFont);
	const fontKind = $derived(isMono ? 'mono' : 'sans');
	const targetLabel = $derived(isMono ? 'Monospace' : 'Text');

	function chooseTarget(value: unknown): void {
		if (value !== 'normal' && value !== 'mono') return;
		target = value;
	}

	// Each search result is drawn in its own family, proxied through this instance
	// so the admin panel never requests fonts from a CDN.
	$effect(() => {
		const matches = results;
		const generation = ++previewGeneration;
		const wanted = new Set(matches.map((match) => match.id));

		for (const [id, face] of [...previewFaces]) {
			if (wanted.has(id)) continue;
			document.fonts.delete(face);
			previewFaces.delete(id);
		}

		for (const match of matches) {
			if (previewFaces.has(match.id)) continue;
			const face = new FontFace(
				`kuva-fontsource-${match.id}`,
				`url("/api/admin/fontsource/preview?id=${match.id}")`,
				{ weight: '100 900', style: 'normal', display: 'swap' },
			);
			previewFaces.set(match.id, face);
			void face
				.load()
				.then(() => {
					if (generation !== previewGeneration || !previewFaces.has(match.id)) return;
					document.fonts.add(face);
				})
				.catch(() => {
					if (generation === previewGeneration) previewFaces.delete(match.id);
				});
		}
	});

	onDestroy(() => {
		if (searchTimer) clearTimeout(searchTimer);
		for (const face of previewFaces.values()) document.fonts.delete(face);
		previewFaces.clear();
		previewGeneration += 1;
	});

	function queueFontSearch(value: string): void {
		query = value;
		error = null;
		searched = false;
		results = [];
		searchRequest += 1;
		if (searchTimer) clearTimeout(searchTimer);
		const term = value.trim();
		if (term.length < 2) {
			searching = false;
			return;
		}
		searching = true;
		searchTimer = setTimeout(() => void runFontSearch(term), 250);
	}

	async function runFontSearch(term: string): Promise<void> {
		const request = ++searchRequest;
		try {
			const { data, error: requestError } = await getApi().api.admin.fontsource.get({
				query: { q: term },
			});
			if (request !== searchRequest) return;
			if (requestError || !data) {
				throw new Error(apiErrorMessage(requestError, 'Could not search Fontsource.'));
			}
			results = data.fonts;
			searched = true;
		} catch (cause) {
			if (request !== searchRequest) return;
			error = apiErrorMessage(cause, 'Could not search Fontsource.');
		} finally {
			if (request === searchRequest) searching = false;
		}
	}

	async function importFont(match: { id: string; family: string }): Promise<void> {
		importing = match.id;
		error = null;
		const importTarget = target;
		try {
			const { data, error: requestError } = await getApi().api.admin.fontsource.post({
				id: match.id,
			});
			if (requestError || !data) {
				throw new Error(apiErrorMessage(requestError, 'Could not import that font.'));
			}
			if (importTarget === 'mono') {
				settings.customMonoFont = data.font;
				settings.monoFont = 'custom';
			} else {
				settings.customFont = data.font;
				settings.font = 'custom';
			}
			query = '';
			results = [];
			searched = false;
		} catch (cause) {
			error = apiErrorMessage(cause, 'Could not import that font.');
		} finally {
			importing = null;
		}
	}

	function removeCustomFont(): void {
		if (isMono) {
			settings.customMonoFont = null;
			if (settings.monoFont === 'custom') settings.monoFont = 'mono';
		} else {
			settings.customFont = null;
			if (settings.font === 'custom') settings.font = 'unbounded';
		}
	}
</script>

<Card size="sm" class="gap-0 py-0">
	<CardHeader
		class="flex flex-row items-center justify-between gap-3 border-b border-white/[0.055] py-3"
	>
		<div class="flex min-w-0 items-center gap-2">
			<CardTitle class="text-[11.5px]">Font import</CardTitle>
			{#if customFont}
				<Badge variant="secondary" class="text-[9px] tracking-[0.08em] uppercase">Imported</Badge>
			{/if}
		</div>
		<Select type="single" value={target} onValueChange={chooseTarget}>
			<SelectTrigger class="h-8 w-[7.5rem] text-[11px]" aria-label="Font import target">
				<span class="truncate">{targetLabel}</span>
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="normal" label="Text">Text</SelectItem>
				<SelectItem value="mono" label="Monospace">Monospace</SelectItem>
			</SelectContent>
		</Select>
	</CardHeader>

	<CardContent class="space-y-3 px-(--card-spacing) py-(--card-spacing)">
		{#if customFont}
			<div class="flex items-center justify-between gap-3">
				<div class="min-w-0">
					<p
						class="truncate text-[12px] font-medium"
						style={`font-family:${instanceFontStack('custom', customFont, fontKind)}`}
					>
						{customFont.family}
					</p>
					<p class="text-overlay0 mt-0.5 text-[9.5px]">
						{customFont.variable ? 'Variable weights' : `Weight ${customFont.weight}`}
						· {customFont.id}
					</p>
				</div>
				<Button type="button" variant="ghost" size="sm" onclick={removeCustomFont}>Remove</Button>
			</div>
			<Separator class="bg-white/[0.055]" />
		{/if}

		<div class="space-y-1.5">
			<div class="relative">
				<Search
					class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
					aria-hidden="true"
				/>
				<Input
					class="bg-crust/25 h-9 pr-9 pl-9 text-[11px]"
					type="search"
					placeholder="Search Fontsource (Inter, JetBrains Mono…)"
					aria-label="Search fonts on Fontsource"
					value={query}
					oninput={(event) => queueFontSearch((event.currentTarget as HTMLInputElement).value)}
					disabled={importing !== null}
				/>
				{#if searching}
					<Loader2
						class="text-overlay0 absolute top-1/2 right-3 size-3.5 -translate-y-1/2 animate-spin"
						aria-hidden="true"
					/>
				{/if}
			</div>

			{#if error}
				<p class="text-red text-[10px]" role="alert">{error}</p>
			{/if}

			{#if results.length > 0}
				<ul
					class="max-h-56 divide-y divide-white/[0.05] overflow-y-auto rounded-lg border border-white/[0.06]"
				>
					{#each results as match (match.id)}
						<li>
							<Button
								type="button"
								variant="ghost"
								class="h-auto w-full justify-between gap-3 rounded-none px-3 py-2 text-left font-normal"
								disabled={importing !== null}
								onclick={() => importFont(match)}
							>
								<span class="min-w-0">
									<span
										class="block truncate text-[15px] leading-5"
										style={`font-family:"kuva-fontsource-${match.id}", ${isMono ? 'ui-monospace, monospace' : 'ui-sans-serif, system-ui, sans-serif'};`}
									>
										{match.family}
									</span>
									<span class="text-overlay0 block text-[9.5px]">{match.id}</span>
								</span>
								{#if importing === match.id}
									<Loader2 class="text-mauve size-3.5 shrink-0 animate-spin" aria-hidden="true" />
								{:else}
									<span class="text-mauve shrink-0 text-[10px] font-semibold">
										Import as {isMono ? 'mono' : 'text'}
									</span>
								{/if}
							</Button>
						</li>
					{/each}
				</ul>
			{:else if searched && !searching}
				<p class="text-overlay0 text-[10px]">
					No Fontsource families match “{query.trim()}”.
				</p>
			{/if}

			<p class="text-overlay0 text-[9px] leading-4">
				Imports are stored with the instance and apply after you save.
			</p>
		</div>
	</CardContent>
</Card>
