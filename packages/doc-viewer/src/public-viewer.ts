import { mount } from 'svelte';
import DocViewer from './DocViewer.svelte';
import { PUBLIC_DOC_VIEWER_COLORS } from './theme';

/**
 * Enhances the server-rendered public file page. The API keeps a download card
 * in the markup so the page works without JavaScript; once this module loads,
 * the shared read-only document viewer replaces it in place.
 */
export function mountPublicDocViewer(root: ParentNode = document): void {
	const shell = root.querySelector<HTMLElement>('[data-doc-viewer]');
	if (!shell || shell.dataset.enhanced === 'true') return;

	const host = shell.querySelector<HTMLElement>('[data-doc-viewer-host]');
	const fallback = shell.querySelector<HTMLElement>('[data-doc-viewer-fallback]');
	const src = shell.dataset.src ?? '';
	const filename = shell.dataset.filename ?? 'Document';
	if (!host || !src) return;

	host.hidden = false;
	fallback?.setAttribute('hidden', '');
	shell.dataset.enhanced = 'true';

	try {
		mount(DocViewer, {
			target: host,
			props: {
				src,
				filename,
				height: 'max(520px, calc(100dvh - 240px))',
				theme: 'dark',
				cssVariables: PUBLIC_DOC_VIEWER_COLORS,
			},
		});
	} catch (error) {
		console.error('[kuva] public document viewer failed to load', error);
		host.hidden = true;
		fallback?.removeAttribute('hidden');
		delete shell.dataset.enhanced;
	}
}

if (typeof document !== 'undefined') {
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', () => mountPublicDocViewer(), { once: true });
	} else {
		mountPublicDocViewer();
	}
}
