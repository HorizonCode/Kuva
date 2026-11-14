<script lang="ts">
	import {
		INSTANCE_BORDER_RADIUS_MAX,
		INSTANCE_BORDER_RADIUS_MIN,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger,
	} from '#lib/components/ui/select/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import { Slider } from '#lib/components/ui/slider/index.ts';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	const radius = $derived(
		Math.min(
			INSTANCE_BORDER_RADIUS_MAX,
			Math.max(INSTANCE_BORDER_RADIUS_MIN, Math.round(Number(settings.borderRadius))),
		),
	);
	const cornerShape = $derived(settings.cornerShape === 'round' ? 'round' : 'squircle');
	const sampleStyle = $derived(
		`border-radius:${radius}px;corner-shape:${cornerShape};--corner-shape:${cornerShape};`,
	);

	function chooseShape(value: unknown): void {
		if (value === 'round' || value === 'squircle') settings.cornerShape = value;
	}
</script>

<div class="space-y-5">
	<div class="space-y-2">
		<div class="flex items-center justify-between gap-3">
			<Label for="brand-radius">Global border radius</Label>
			<Badge variant="secondary" class="font-mono tabular-nums">{radius}px</Badge>
		</div>
		<Slider
			id="brand-radius"
			value={radius}
			min={INSTANCE_BORDER_RADIUS_MIN}
			max={INSTANCE_BORDER_RADIUS_MAX}
			step={1}
			aria-label="Global border radius"
			onValueChange={(value) => (settings.borderRadius = value)}
		/>
		<div class="text-overlay0 flex justify-between text-[8.5px] tracking-[0.1em] uppercase">
			<span>Square</span>
			<span>Soft</span>
		</div>
		<p class="text-overlay0 text-[9.5px] leading-4">
			Scales cards, controls, dialogs and navigation together. 0 keeps the layout square.
		</p>
	</div>

	<Separator class="bg-white/[0.055]" />

	<div class="space-y-2">
		<Label for="brand-corner-shape">Corner shape</Label>
		<Select type="single" value={cornerShape} onValueChange={chooseShape}>
			<SelectTrigger id="brand-corner-shape" class="h-10 w-full text-[12px]">
				<span>{cornerShape === 'squircle' ? 'Squircle' : 'Rounded'}</span>
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="squircle" label="Squircle — continuous corners">Squircle</SelectItem>
				<SelectItem value="round" label="Rounded — circular corners">Rounded</SelectItem>
			</SelectContent>
		</Select>
		<p class="text-overlay0 text-[9.5px] leading-4">
			Squircle uses native CSS <code class="text-subtext0">corner-shape</code>. Chrome and Edge 139+
			render it; other browsers keep rounded corners.
		</p>
	</div>

	<div
		class="border-surface1/35 bg-crust/25 flex items-center gap-3 rounded-[var(--radius)] border p-3"
	>
		<div
			class="border-surface1/50 bg-surface0/40 grid size-12 shrink-0 place-items-center border"
			style={sampleStyle}
		>
			<span class="bg-mauve/70 h-2 w-6 rounded-full"></span>
		</div>
		<div class="min-w-0">
			<p class="text-[10px] font-semibold">
				{radius}px · {cornerShape === 'squircle' ? 'Squircle' : 'Rounded'}
			</p>
			<p class="text-overlay0 mt-0.5 text-[9px] leading-4">
				Cards, controls and overlays follow this geometry.
			</p>
		</div>
	</div>
</div>
