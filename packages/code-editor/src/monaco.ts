import * as monaco from 'monaco-editor';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import {
	KUVA_EDITOR_THEME,
	KUVA_PUBLIC_EDITOR_THEME,
	kuvaEditorTheme,
	kuvaPublicEditorTheme,
} from './theme';

type MonacoEnvironment = {
	getWorker(workerId: string, label: string): Worker;
};

const workerScope = globalThis as typeof globalThis & {
	MonacoEnvironment?: MonacoEnvironment;
};

workerScope.MonacoEnvironment = {
	getWorker(_workerId, label) {
		if (label === 'json') return new JsonWorker();
		if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
		if (label === 'html' || label === 'handlebars' || label === 'razor') {
			return new HtmlWorker();
		}
		if (label === 'typescript' || label === 'javascript') return new TsWorker();
		return new EditorWorker();
	},
};

monaco.editor.defineTheme(KUVA_EDITOR_THEME, kuvaEditorTheme);
monaco.editor.defineTheme(KUVA_PUBLIC_EDITOR_THEME, kuvaPublicEditorTheme);

monaco.languages.register({ id: 'svelte', extensions: ['.svelte'] });
monaco.languages.setMonarchTokensProvider('svelte', {
	defaultToken: '',
	tokenPostfix: '',
	brackets: [
		{ open: '{', close: '}', token: 'delimiter.curly' },
		{ open: '[', close: ']', token: 'delimiter.square' },
		{ open: '(', close: ')', token: 'delimiter.parenthesis' },
	],
	tokenizer: {
		root: [
			[/<!--/, 'comment', '@comment'],
			[/<script(?:\s[^>]*)?>/, { token: 'tag', next: '@script' }],
			[/<style(?:\s[^>]*)?>/, { token: 'tag', next: '@style' }],
			[/<\/?[\w-]+/, 'tag'],
			[/[a-zA-Z_:][\w:.-]*(?=\s*=)/, 'attribute.name'],
			[/"[^"]*"|'[^']*'/, 'string'],
			[/\{[#:/@][^}]*\}/, 'keyword.control'],
			[/\{[^}]*\}/, 'delimiter.curly'],
			[/[{}]/, '@brackets'],
		],
		script: [
			[/<\/script\s*>/, { token: 'tag', next: '@pop' }],
			[/\/\/.*$/, 'comment'],
			[/\/\*/, 'comment', '@comment'],
			[/"[^"]*"|'[^']*'|`[^`]*`/, 'string'],
			[
				/\b(let|const|var|function|return|if|else|for|of|in|while|new|class|extends|import|export|from|async|await|try|catch|throw)\b/,
				'keyword',
			],
			[/\b(true|false|null|undefined)\b/, 'constant.language'],
			[/\d+(\.\d+)?/, 'number'],
			[/[a-zA-Z_$][\w$]*/, 'identifier'],
			[/[{}()\[\]]/, '@brackets'],
		],
		style: [
			[/<\/style\s*>/, { token: 'tag', next: '@pop' }],
			[/\/\*/, 'comment', '@comment'],
			[/[.#][\w-]+/, 'tag'],
			[/--[\w-]+/, 'variable'],
			[/[a-zA-Z-]+(?=\s*:)/, 'attribute.name'],
			[/"[^"]*"|'[^']*'/, 'string'],
			[/[{}();,]/, 'delimiter'],
		],
		comment: [
			[/[^/*]+/, 'comment'],
			[/\*\//, 'comment', '@pop'],
			[/[/*]/, 'comment'],
		],
	},
});
monaco.languages.setLanguageConfiguration('svelte', {
	comments: { lineComment: '//', blockComment: ['/*', '*/'] },
	brackets: [
		['{', '}'],
		['[', ']'],
		['(', ')'],
	],
	autoClosingPairs: [
		{ open: '{', close: '}' },
		{ open: '[', close: ']' },
		{ open: '(', close: ')' },
		{ open: '"', close: '"' },
		{ open: "'", close: "'" },
		{ open: '`', close: '`' },
	],
});

export { monaco };
