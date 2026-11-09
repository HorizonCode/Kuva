import { LanguageDetector } from './language-detector';

export interface CodeLanguage {
	/** Stable language id used by the picker, detector, and archive previews. */
	id: string;
	name: string;
	/** Monaco language id used for highlighting when it differs from `id`. */
	monacoId?: string;
	/** LanguageDetector ids that should resolve to this language. */
	detectorIds?: string[];
}

export const CODE_LANGUAGES: CodeLanguage[] = [
	{ id: 'plaintext', name: 'Plain text' },
	{ id: 'typescript', name: 'TypeScript', detectorIds: ['typescript'] },
	{ id: 'javascript', name: 'JavaScript', detectorIds: ['javascript'] },
	{ id: 'python', name: 'Python', detectorIds: ['python'] },
	{ id: 'java', name: 'Java', detectorIds: ['java'] },
	{ id: 'csharp', name: 'C#', detectorIds: ['csharp'] },
	{ id: 'go', name: 'Go', detectorIds: ['go'] },
	{ id: 'rust', name: 'Rust', detectorIds: ['rust'] },
	{ id: 'cpp', name: 'C / C++', detectorIds: ['c', 'cpp'] },
	{ id: 'ruby', name: 'Ruby', detectorIds: ['ruby'] },
	{ id: 'php', name: 'PHP', detectorIds: ['php'] },
	{ id: 'swift', name: 'Swift', detectorIds: ['swift'] },
	{ id: 'kotlin', name: 'Kotlin', detectorIds: ['kotlin'] },
	{ id: 'dart', name: 'Dart', detectorIds: ['dart'] },
	{ id: 'scala', name: 'Scala', detectorIds: ['scala'] },
	{ id: 'lua', name: 'Lua', detectorIds: ['lua'] },
	{ id: 'r', name: 'R', detectorIds: ['r'] },
	{ id: 'perl', name: 'Perl', detectorIds: ['perl'] },
	{ id: 'shell', name: 'Bash / Shell', detectorIds: ['bash'] },
	{ id: 'powershell', name: 'PowerShell', detectorIds: ['powershell'] },
	{ id: 'sql', name: 'SQL', detectorIds: ['sql'] },
	{ id: 'html', name: 'HTML', detectorIds: ['html'] },
	{ id: 'css', name: 'CSS', detectorIds: ['css'] },
	{ id: 'scss', name: 'SCSS', detectorIds: ['scss'] },
	{ id: 'less', name: 'Less' },
	{ id: 'json', name: 'JSON', detectorIds: ['json'] },
	{ id: 'yaml', name: 'YAML', detectorIds: ['yaml'] },
	{ id: 'xml', name: 'XML', detectorIds: ['xml'] },
	{ id: 'markdown', name: 'Markdown', detectorIds: ['markdown'] },
	{ id: 'dockerfile', name: 'Dockerfile', detectorIds: ['dockerfile'] },
	{ id: 'graphql', name: 'GraphQL', detectorIds: ['graphql'] },
	{ id: 'objective-c', name: 'Objective-C', detectorIds: ['objectivec'] },
	{ id: 'clojure', name: 'Clojure', detectorIds: ['clojure'] },
	{ id: 'fsharp', name: 'F#', detectorIds: ['fsharp'] },
	{ id: 'elixir', name: 'Elixir', detectorIds: ['elixir'] },
	{ id: 'julia', name: 'Julia', detectorIds: ['julia'] },
	{ id: 'solidity', name: 'Solidity', detectorIds: ['solidity'] },
	{ id: 'protobuf', name: 'Protocol Buffers', detectorIds: ['protobuf'] },
	{ id: 'vb', name: 'Visual Basic .NET', detectorIds: ['vb'] },
	{ id: 'ini', name: 'INI', detectorIds: ['ini'] },
	{ id: 'haskell', name: 'Haskell', detectorIds: ['haskell'], monacoId: 'plaintext' },
	{ id: 'erlang', name: 'Erlang', detectorIds: ['erlang'], monacoId: 'plaintext' },
	{ id: 'matlab', name: 'MATLAB', detectorIds: ['matlab'], monacoId: 'plaintext' },
	{ id: 'groovy', name: 'Groovy', detectorIds: ['groovy'], monacoId: 'java' },
	{ id: 'zig', name: 'Zig', detectorIds: ['zig'], monacoId: 'cpp' },
	{ id: 'svelte', name: 'Svelte', detectorIds: ['svelte'], monacoId: 'svelte' },
	{ id: 'vue', name: 'Vue', detectorIds: ['vue'], monacoId: 'html' },
	{ id: 'toml', name: 'TOML', detectorIds: ['toml'], monacoId: 'ini' },
	{ id: 'nim', name: 'Nim', detectorIds: ['nim'], monacoId: 'python' },
	{ id: 'crystal', name: 'Crystal', detectorIds: ['crystal'], monacoId: 'ruby' },
	{ id: 'assembly', name: 'Assembly (x86)', detectorIds: ['assembly'], monacoId: 'plaintext' },
	{ id: 'makefile', name: 'Makefile', detectorIds: ['makefile'], monacoId: 'shell' },
].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

const LANGUAGE_BY_ID = new Map(CODE_LANGUAGES.map((language) => [language.id, language]));
const LANGUAGE_BY_DETECTOR_ID = new Map<string, CodeLanguage>();
for (const language of CODE_LANGUAGES) {
	for (const detectorId of language.detectorIds ?? []) {
		LANGUAGE_BY_DETECTOR_ID.set(detectorId, language);
	}
}

const detector = new LanguageDetector();
const detectorCandidates = [...LANGUAGE_BY_DETECTOR_ID.keys()];
const DETECTION_SAMPLE_SIZE = 24_000;
const MIN_DETECTION_SCORE = 4;

export function languageName(id: string): string {
	return LANGUAGE_BY_ID.get(id)?.name ?? 'Plain text';
}

export function monacoLanguageId(id: string): string {
	return LANGUAGE_BY_ID.get(id)?.monacoId ?? id;
}

/**
 * Score a paste against the browser-safe regex signatures ported from the
 * ShareX service. Detection is intentionally best-effort; the language picker
 * remains the source of truth when a guess is ambiguous.
 */
export function detectCodeLanguage(text: string): CodeLanguage | null {
	const sample = text.slice(0, DETECTION_SAMPLE_SIZE);
	if (sample.trim().length < 8) return null;

	const result = detector.detect(sample, { candidates: detectorCandidates });
	if (!result.language || result.rawScore < MIN_DETECTION_SCORE) return null;

	return LANGUAGE_BY_DETECTOR_ID.get(result.language) ?? null;
}
