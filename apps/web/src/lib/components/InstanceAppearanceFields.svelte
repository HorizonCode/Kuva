<script lang="ts">
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import InstanceFontImport from '#lib/components/InstanceFontImport.svelte';
	import InstanceFontPicker from '#lib/components/InstanceFontPicker.svelte';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	const colorFields = [
		{ key: 'accentColor' as const, label: 'Accent', hint: 'Links, highlights, focus rings' },
		{ key: 'backgroundColor' as const, label: 'Background', hint: 'Page and app background' },
		{ key: 'surfaceColor' as const, label: 'Surface', hint: 'Cards, panels and inputs' },
		{ key: 'textColor' as const, label: 'Text', hint: 'Primary copy and controls' },
	];
</script>

<div class="space-y-5">
	<section class="space-y-3" aria-labelledby="brand-colors-heading">
		<div class="flex items-center justify-between gap-3">
			<h4 id="brand-colors-heading" class="text-[11px] font-semibold">Colors</h4>
			<span class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Hex</span>
		</div>
		<div class="grid gap-3 sm:grid-cols-2">
			{#each colorFields as field (field.key)}
				<div class="space-y-1.5">
					<Label for={`brand-${field.key}`}>{field.label}</Label>
					<div class="flex items-center gap-2">
						<Input
							type="color"
							class="color-swatch border-surface1/60 bg-surface0 h-10 w-11 shrink-0 cursor-pointer rounded-[var(--radius-control-sm)] p-1"
							bind:value={settings[field.key]}
							aria-label={`${field.label} color picker`}
						/>
						<Input
							id={`brand-${field.key}`}
							class="h-10 font-mono text-[11px] uppercase"
							bind:value={settings[field.key]}
							maxlength={7}
							spellcheck="false"
							autocomplete="off"
						/>
					</div>
					<p class="text-overlay0 text-[9px] leading-4">{field.hint}</p>
				</div>
			{/each}
		</div>
	</section>

	<Separator class="bg-white/[0.055]" />

	<section class="space-y-3" aria-labelledby="brand-type-heading">
		<div class="flex items-center justify-between gap-3">
			<h4 id="brand-type-heading" class="text-[11px] font-semibold">Type</h4>
			<span class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Self-hosted</span>
		</div>
		<div class="grid gap-4 sm:grid-cols-2">
			<InstanceFontPicker {settings} kind="normal" />
			<InstanceFontPicker {settings} kind="mono" />
		</div>
		<InstanceFontImport {settings} />
	</section>
</div>
