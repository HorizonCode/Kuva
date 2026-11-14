<script lang="ts">
	import {
		Select,
		SelectContent,
		SelectGroup,
		SelectItem,
		SelectLabel,
		SelectTrigger,
	} from '#lib/components/ui/select/index.ts';
	import { CODE_LANGUAGES, languageName } from '@kuva/code-editor';

	let { value = $bindable('auto') }: { value?: string } = $props();

	const selectedName = $derived(value === 'auto' ? 'Auto-detect' : languageName(value));
</script>

<Select type="single" bind:value>
	<SelectTrigger
		size="sm"
		class="text-subtext0 h-7 gap-1.5 rounded-lg border-white/[0.08] bg-white/[0.03] px-2 text-[10px] hover:bg-white/[0.06]"
		aria-label="Editor language"
	>
		<span class="max-w-32 truncate">{selectedName}</span>
	</SelectTrigger>
	<SelectContent class="max-h-72 w-48">
		<SelectGroup>
			<SelectLabel class="text-[10px]">Editor language</SelectLabel>
			<SelectItem value="auto" label="Auto-detect">Auto-detect</SelectItem>
			{#each CODE_LANGUAGES as language (language.id)}
				<SelectItem value={language.id} label={language.name}>{language.name}</SelectItem>
			{/each}
		</SelectGroup>
	</SelectContent>
</Select>
