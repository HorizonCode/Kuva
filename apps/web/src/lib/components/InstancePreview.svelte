<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		DEFAULT_INSTANCE_SETTINGS,
		INSTANCE_BORDER_RADIUS_MAX,
		INSTANCE_BORDER_RADIUS_MIN,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { instanceFontFace, instanceFontStack, previewColor } from '$lib/instance.svelte';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	const colors = $derived({
		accent: previewColor(settings.accentColor, DEFAULT_INSTANCE_SETTINGS.accentColor),
		background: previewColor(
			settings.backgroundColor,
			DEFAULT_INSTANCE_SETTINGS.backgroundColor,
		),
		surface: previewColor(settings.surfaceColor, DEFAULT_INSTANCE_SETTINGS.surfaceColor),
		text: previewColor(settings.textColor, DEFAULT_INSTANCE_SETTINGS.textColor),
	});
	const fontStack = $derived(instanceFontStack(settings.font, settings.customFont));
	const monoFontStack = $derived(
		instanceFontStack(settings.monoFont, settings.customMonoFont, 'mono'),
	);
	const radius = $derived(
		Math.min(
			INSTANCE_BORDER_RADIUS_MAX,
			Math.max(INSTANCE_BORDER_RADIUS_MIN, Math.round(Number(settings.borderRadius))),
		),
	);
	const cornerShape = $derived(settings.cornerShape === 'round' ? 'round' : 'squircle');
	const previewFontFace = $derived(instanceFontFace(settings));
	let previewStyle: HTMLStyleElement | null = null;

	$effect(() => {
		if (!previewStyle) {
			previewStyle = document.createElement('style');
			document.head.appendChild(previewStyle);
		}
		previewStyle.textContent = previewFontFace;
	});

	onDestroy(() => {
		previewStyle?.remove();
		previewStyle = null;
	});
</script>

<section
	class="overflow-hidden rounded-2xl border p-4 shadow-[0_24px_60px_-45px_rgba(0,0,0,0.9)] sm:p-5"
	style={`background:${colors.background}; color:${colors.text}; border-color:color-mix(in srgb, ${colors.surface} 76%, ${colors.text} 24%); border-radius:${radius}px; corner-shape:${cornerShape}; --corner-shape:${cornerShape}; font-family:${fontStack};`}
	aria-label="Public home preview"
>
	<div class="flex items-center justify-between gap-3">
		<div class="flex min-w-0 items-center gap-2.5">
			<img src={settings.logo ?? '/kuva-logo.svg'} alt="" class="size-7 shrink-0 object-contain" />
			<span class="truncate text-[12px] font-semibold tracking-[-0.04em]">
				{settings.name.trim() || 'Kuva'}
			</span>
		</div>
		<span
			class="shrink-0 rounded-full px-2.5 py-1.5 text-[8px] font-semibold"
			style={`background:${colors.accent}; color:${colors.background};`}
		>
			Share a file
		</span>
	</div>

	<div class="py-6 text-center sm:py-8">
		<p class="text-[clamp(1.4rem,4vw,2rem)] leading-[1.02] font-semibold tracking-[-0.05em]">
			{settings.headline.trim() || 'Upload anything.'}<br />
			<span style={`color:${colors.accent};`}>
				{settings.headlineAccent.trim() || 'Share one link.'}
			</span>
		</p>
		<p
			class="mx-auto mt-3 max-h-[3.75rem] max-w-sm overflow-hidden text-[10px] leading-5 opacity-70"
			style={`color:${colors.text};`}
		>
			{settings.description.trim() ||
				'Images, files, text and short links, hosted on this instance.'}
		</p>
		<div
			class="mx-auto mt-4 flex w-fit max-w-full items-center gap-2 overflow-hidden border px-2.5 py-1.5 text-left"
			style={`background:color-mix(in srgb, ${colors.surface} 45%, ${colors.background} 55%); border-color:color-mix(in srgb, ${colors.surface} 76%, ${colors.text} 24%); color:${colors.text}; border-radius:${Math.round(radius * 0.62)}px; corner-shape:${cornerShape}; --corner-shape:${cornerShape};`}
		>
			<span
				class="shrink-0 text-[8px] font-semibold tracking-[0.12em] uppercase opacity-40"
				style={`font-family:${fontStack};`}>Code</span
			>
			<span class="h-3 w-px shrink-0 opacity-15" style={`background:${colors.text};`}></span>
			<code
				class="min-w-0 truncate text-[9px] leading-5"
				style={`font-family:${monoFontStack};`}
			>
				<span style={`color:${colors.accent};`}>const</span> shared = await upload(file);
			</code>
		</div>
	</div>

	<div
		class="flex items-center justify-between gap-3 border-t pt-3 text-[8px] opacity-55"
		style={`border-color:${colors.surface};`}
	>
		<span class="shrink-0">Private by default</span>
		<span class="truncate text-right">{settings.footerText.trim() || 'Self-hosted'}</span>
	</div>
</section>
