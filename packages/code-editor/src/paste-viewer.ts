import { mount } from 'svelte';
import CodeEditor from './CodeEditor.svelte';
import { detectCodeLanguage } from './languages';
import { KUVA_PUBLIC_EDITOR_THEME } from './theme';

/**
 * Enhances the server-rendered paste page. The API emits an escaped <pre> so the
 * page still works without JavaScript; once this module loads, the shared
 * read-only CodeEditor replaces it in place.
 */
export function mountPasteViewer(root: ParentNode = document): void {
	const shell = root.querySelector<HTMLElement>('[data-paste-viewer]');
	if (!shell || shell.dataset.enhanced === 'true') return;

	const source = shell.querySelector<HTMLElement>('[data-paste-source]');
	const host = shell.querySelector<HTMLElement>('[data-paste-editor]');
	if (!source || !host) return;

	const text = source.textContent ?? '';
	const detected = detectCodeLanguage(text);
	const height = 'max(420px, calc(100dvh - 230px))';
	const languageLabel = shell.querySelector<HTMLElement>('[data-paste-language]');
	if (languageLabel) languageLabel.textContent = detected?.name ?? 'Plain text';

	host.hidden = false;
	source.hidden = true;
	shell.dataset.enhanced = 'true';

	try {
		mount(CodeEditor, {
			target: host,
			props: {
				value: text,
				language: detected?.id ?? 'plaintext',
				readonly: true,
				height,
				theme: KUVA_PUBLIC_EDITOR_THEME,
				ariaLabel: 'Paste content',
			},
		});
	} catch (error) {
		console.error('[kuva] paste viewer failed to load', error);
		source.hidden = false;
		host.hidden = true;
		delete shell.dataset.enhanced;
	}
}

if (typeof document !== 'undefined') {
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', () => mountPasteViewer(), { once: true });
	} else {
		mountPasteViewer();
	}
}
