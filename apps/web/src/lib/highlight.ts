import { detectCodeLanguage } from '@kuva/code-editor';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import dart from 'highlight.js/lib/languages/dart';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import graphql from 'highlight.js/lib/languages/graphql';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import less from 'highlight.js/lib/languages/less';
import lua from 'highlight.js/lib/languages/lua';
import markdown from 'highlight.js/lib/languages/markdown';
import perl from 'highlight.js/lib/languages/perl';
import php from 'highlight.js/lib/languages/php';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import r from 'highlight.js/lib/languages/r';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scala from 'highlight.js/lib/languages/scala';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('css', css);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('go', go);
hljs.registerLanguage('graphql', graphql);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('java', java);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('kotlin', kotlin);
hljs.registerLanguage('less', less);
hljs.registerLanguage('lua', lua);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('perl', perl);
hljs.registerLanguage('php', php);
hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('python', python);
hljs.registerLanguage('r', r);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('scala', scala);
hljs.registerLanguage('scss', scss);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);

/** Stable Kuva language ids mapped to their highlight.js grammar names. */
const HIGHLIGHT_LANGUAGES: Record<string, string> = {
	javascript: 'javascript',
	typescript: 'typescript',
	json: 'json',
	html: 'xml',
	xml: 'xml',
	css: 'css',
	scss: 'scss',
	less: 'less',
	markdown: 'markdown',
	yaml: 'yaml',
	shell: 'bash',
	python: 'python',
	ruby: 'ruby',
	go: 'go',
	rust: 'rust',
	java: 'java',
	kotlin: 'kotlin',
	cpp: 'cpp',
	csharp: 'csharp',
	php: 'php',
	swift: 'swift',
	sql: 'sql',
	graphql: 'graphql',
	dockerfile: 'dockerfile',
	toml: 'ini',
	ini: 'ini',
	diff: 'diff',
	lua: 'lua',
	perl: 'perl',
	r: 'r',
	scala: 'scala',
	dart: 'dart',
	powershell: 'powershell',
};

/**
 * Filename extensions are a stronger signal than content detection for
 * gallery files, so they win whenever they identify a known language.
 */
const EXTENSION_LANGUAGES: Record<string, string> = {
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	jsx: 'javascript',
	ts: 'typescript',
	mts: 'typescript',
	cts: 'typescript',
	tsx: 'typescript',
	json: 'json',
	jsonc: 'json',
	json5: 'json',
	html: 'html',
	htm: 'html',
	svg: 'html',
	vue: 'html',
	svelte: 'html',
	xml: 'xml',
	css: 'css',
	scss: 'scss',
	sass: 'scss',
	less: 'less',
	md: 'markdown',
	markdown: 'markdown',
	mdx: 'markdown',
	yml: 'yaml',
	yaml: 'yaml',
	sh: 'shell',
	bash: 'shell',
	zsh: 'shell',
	fish: 'shell',
	py: 'python',
	rb: 'ruby',
	go: 'go',
	rs: 'rust',
	java: 'java',
	kt: 'kotlin',
	kts: 'kotlin',
	c: 'cpp',
	h: 'cpp',
	cc: 'cpp',
	cpp: 'cpp',
	cxx: 'cpp',
	hpp: 'cpp',
	cs: 'csharp',
	php: 'php',
	swift: 'swift',
	sql: 'sql',
	graphql: 'graphql',
	gql: 'graphql',
	toml: 'toml',
	ini: 'ini',
	cfg: 'ini',
	conf: 'ini',
	properties: 'ini',
	env: 'ini',
	diff: 'diff',
	patch: 'diff',
	lua: 'lua',
	pl: 'perl',
	r: 'r',
	scala: 'scala',
	dart: 'dart',
	ps1: 'powershell',
};

/**
 * Resolve a language id for a preview from its filename first, then fall back
 * to content detection. Returns `null` when the text should stay plain.
 */
export function resolveLanguage(code: string, filename = ''): string | null {
	const basename = (filename.trim().toLowerCase().split(/[\\/]/).pop() ?? '').trim();
	if (!basename) return detectCodeLanguage(code)?.id ?? null;

	if (basename === 'dockerfile' || basename.startsWith('dockerfile.')) return 'dockerfile';

	const dot = basename.lastIndexOf('.');
	const extension =
		dot > 0 ? basename.slice(dot + 1) : basename.startsWith('.') ? basename.slice(1) : '';
	const byExtension = EXTENSION_LANGUAGES[extension];
	if (byExtension) return byExtension;

	return detectCodeLanguage(code)?.id ?? null;
}

/** Highlight code and return escaped HTML, or `null` for plain text. */
export function highlightCode(code: string, languageId: string | null): string | null {
	if (!languageId) return null;
	const language = HIGHLIGHT_LANGUAGES[languageId] ?? languageId;
	if (!hljs.getLanguage(language)) return null;
	try {
		return hljs.highlight(code, { language, ignoreIllegals: true }).value;
	} catch {
		return null;
	}
}
