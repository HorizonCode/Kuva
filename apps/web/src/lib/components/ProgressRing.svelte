<script lang="ts">
	let {
		progress = 0,
		size = 56,
		stroke = 4,
		tone = 'mauve',
	}: {
		progress?: number;
		size?: number;
		stroke?: number;
		tone?: 'mauve' | 'yellow' | 'red';
	} = $props();

	const radius = $derived((size - stroke) / 2);
	const circumference = $derived(2 * Math.PI * radius);
	const offset = $derived(
		circumference - (Math.min(100, Math.max(0, progress)) / 100) * circumference,
	);
	const toneClass = $derived(
		tone === 'red' ? 'text-red' : tone === 'yellow' ? 'text-yellow' : 'text-mauve',
	);
</script>

<div
	class="relative inline-grid place-items-center"
	style={`width:${size}px;height:${size}px`}
	aria-hidden="true"
>
	<svg width={size} height={size} class="-rotate-90">
		<circle
			cx={size / 2}
			cy={size / 2}
			r={radius}
			fill="none"
			stroke="var(--surface1)"
			stroke-width={stroke}
		/>
		<circle
			cx={size / 2}
			cy={size / 2}
			r={radius}
			fill="none"
			stroke="currentColor"
			stroke-width={stroke}
			stroke-linecap="round"
			stroke-dasharray={circumference}
			stroke-dashoffset={offset}
			class={toneClass}
			style="transition: stroke-dashoffset 220ms ease-out"
		/>
	</svg>
	<span class="text-text absolute text-[10px] font-semibold tabular-nums"
		>{Math.round(progress)}%</span
	>
</div>
