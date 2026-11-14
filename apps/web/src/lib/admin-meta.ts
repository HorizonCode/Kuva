import { AlignLeft, File, Image as ImageIcon, Link2 } from '@lucide/svelte';

export const uploadKindMeta = {
	image: {
		label: 'Images',
		singular: 'Image',
		icon: ImageIcon,
		iconClass: 'text-mauve',
		chipClass: 'border-mauve/20 bg-mauve/8 text-mauve',
		barClass: 'bg-mauve',
	},
	file: {
		label: 'Files',
		singular: 'File',
		icon: File,
		iconClass: 'text-lavender',
		chipClass: 'border-lavender/20 bg-lavender/8 text-lavender',
		barClass: 'bg-lavender',
	},
	text: {
		label: 'Pastes',
		singular: 'Paste',
		icon: AlignLeft,
		iconClass: 'text-yellow',
		chipClass: 'border-yellow/20 bg-yellow/8 text-yellow',
		barClass: 'bg-yellow',
	},
	link: {
		label: 'Links',
		singular: 'Link',
		icon: Link2,
		iconClass: 'text-green',
		chipClass: 'border-green/20 bg-green/8 text-green',
		barClass: 'bg-green',
	},
} as const;

export const uploadStatusMeta = {
	ready: {
		label: 'Ready',
		chipClass: 'border-green/25 bg-green/8 text-green',
		barClass: 'bg-green',
	},
	processing: {
		label: 'Processing',
		chipClass: 'border-yellow/25 bg-yellow/8 text-yellow',
		barClass: 'bg-yellow',
	},
	failed: {
		label: 'Failed',
		chipClass: 'border-red/25 bg-red/8 text-red',
		barClass: 'bg-red',
	},
	quarantined: {
		label: 'Quarantined',
		chipClass: 'border-red/30 bg-red/10 text-red',
		barClass: 'bg-red',
	},
} as const;
