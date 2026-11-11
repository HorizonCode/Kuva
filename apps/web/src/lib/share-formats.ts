import type { UploadKind } from '@kuva/shared';

export interface ShareCodeTarget {
	name: string;
	kind: UploadKind;
	pageUrl: string;
	rawUrl: string;
	targetUrl?: string | null;
}

export interface ShareCodes {
	page: string;
	direct: string;
	directLabel: string;
	markdown: string;
	html: string;
	bbcode: string;
}

function escapeMarkdown(value: string): string {
	return value.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]');
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

export function shareCodes(target: ShareCodeTarget): ShareCodes {
	const name = target.name.trim() || 'Kuva upload';
	const direct =
		target.kind === 'image' || target.kind === 'file'
			? target.rawUrl
			: target.kind === 'link'
				? target.targetUrl?.trim() || target.pageUrl
				: target.pageUrl;
	const directLabel =
		target.kind === 'image' || target.kind === 'file'
			? 'Direct file'
			: target.kind === 'link'
				? 'Destination'
				: 'Direct file';
	const page = target.pageUrl;
	const safeName = escapeMarkdown(name);
	const htmlName = escapeHtml(name);
	const htmlPage = escapeHtml(page);
	const htmlDirect = escapeHtml(direct);

	return {
		page,
		direct,
		directLabel,
		markdown:
			target.kind === 'image' ? `![${safeName}](${target.rawUrl})` : `[${safeName}](${page})`,
		html:
			target.kind === 'image'
				? `<a href="${htmlPage}"><img src="${htmlDirect}" alt="${htmlName}"></a>`
				: `<a href="${htmlPage}">${htmlName}</a>`,
		bbcode:
			target.kind === 'image'
				? `[url=${page}][img]${direct}[/img][/url]`
				: `[url=${page}]${name}[/url]`,
	};
}
