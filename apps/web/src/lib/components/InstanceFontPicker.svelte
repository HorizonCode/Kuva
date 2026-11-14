<script lang="ts">
	import {
		INSTANCE_FONTS,
		INSTANCE_MONO_FONTS,
		type InstanceFont,
		type InstanceMonoFont,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { Label } from '#lib/components/ui/label/index.ts';
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger,
	} from '#lib/components/ui/select/index.ts';
	import { instanceFontStack } from '#lib/instance.svelte.ts';

	let { settings, kind }: { settings: InstanceSettingsDTO; kind: 'normal' | 'mono' } = $props();

	const isMono = $derived(kind === 'mono');
	const selectId = $derived(isMono ? 'brand-mono-font' : 'brand-font');
	const options = $derived(
		isMono
			? INSTANCE_MONO_FONTS
			: INSTANCE_FONTS.filter((font) => font.id !== 'mono' || settings.font === 'mono'),
	);
	const selectedId = $derived(isMono ? settings.monoFont : settings.font);
	const customFont = $derived(isMono ? settings.customMonoFont : settings.customFont);
	const fontStack = $derived(instanceFontStack(selectedId, customFont, isMono ? 'mono' : 'sans'));
	const selectedLabel = $derived(
		selectedId === 'custom' && customFont
			? customFont.family
			: (options.find((font) => font.id === selectedId)?.label ?? 'Choose a font'),
	);
	const title = $derived(isMono ? 'Monospace font' : 'Font');
	const description = $derived(
		isMono
			? 'Used for code, IDs and tabular details.'
			: 'Used for body copy, headings and controls.',
	);
	const sample = $derived(isMono ? 'const shared = await upload(file);' : 'Upload anything.');

	function chooseFont(value: unknown): void {
		if (typeof value !== 'string') return;
		if (isMono) settings.monoFont = value as InstanceMonoFont;
		else settings.font = value as InstanceFont;
	}
</script>

<div class="min-w-0 space-y-2">
	<div class="flex items-center justify-between gap-2">
		<Label for={selectId}>{title}</Label>
		<span class="text-overlay0 text-[9px] font-medium tracking-[0.1em] uppercase">
			{isMono ? 'Mono' : 'Text'}
		</span>
	</div>

	<Select type="single" value={selectedId} onValueChange={chooseFont}>
		<SelectTrigger
			id={selectId}
			class="bg-crust/35 h-11 w-full rounded-[var(--radius-control-lg)] border-white/[0.075] px-3 text-[13px] shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] hover:border-white/[0.12]"
		>
			<span class="truncate" style={`font-family:${fontStack}`}>{selectedLabel}</span>
		</SelectTrigger>
		<SelectContent>
			{#each options as font (font.id)}
				<SelectItem value={font.id} label={`${font.label} — ${font.hint}`}>
					<span class="flex min-w-0 flex-col">
						<span
							class="truncate"
							style={`font-family:${instanceFontStack(font.id, null, isMono ? 'mono' : 'sans')}`}
						>
							{font.label}
						</span>
						<span class="text-muted-foreground text-[10px] leading-4">{font.hint}</span>
					</span>
				</SelectItem>
			{/each}
			{#if customFont}
				<SelectItem value="custom" label={`${customFont.family} — Imported from Fontsource`}>
					<span class="flex min-w-0 flex-col">
						<span
							class="truncate"
							style={`font-family:${instanceFontStack('custom', customFont, isMono ? 'mono' : 'sans')}`}
						>
							{customFont.family}
						</span>
						<span class="text-muted-foreground text-[10px] leading-4">
							Imported from Fontsource
						</span>
					</span>
				</SelectItem>
			{/if}
		</SelectContent>
	</Select>

	<p class="text-overlay0 text-[9.5px] leading-4">{description}</p>
	<div
		class="border-surface1/30 bg-crust/25 text-subtext0 mt-1 rounded-lg border px-2.5 py-2 text-[11px]"
		style={`font-family:${fontStack}`}
	>
		{sample}
	</div>
</div>
