/**
 * LanguageDetector
 * ------------------------------------------------------------------
 * A dependency-free, browser-compatible code language detector based
 * on weighted regex signature scanning, optionally combined with
 * filename/extension matching.
 *
 * IMPORTANT — read before relying on this in production:
 * Syntax-only detection is inherently ambiguous (e.g. `let x = 5;` is
 * valid in JS, TS, Rust-like, Kotlin, Swift, Dart...). This utility
 * scores every language's signature patterns against the snippet and
 * returns the highest-scoring match plus a confidence value, but it
 * CANNOT guarantee correctness — no syntax-only detector can. For
 * short or generic snippets, accuracy drops. If you have any side
 * channel available (file extension, fenced-code-block language tag,
 * explicit user selection), prefer that over content-sniffing — which
 * is exactly what the optional `filename` option below lets you use.
 *
 * Usage:
 *   const detector = new LanguageDetector();
 *   const result = detector.detect(code);
 *   // { language: 'typescript', confidence: 0.82, scores: [...] }
 *
 *   // With a filename hint (recommended whenever available):
 *   const result = detector.detect(code, { filename: 'getMe.ts' });
 *
 * Tuning:
 *   - Add/edit signatures in the `signatures` array below.
 *   - Each pattern has a `weight`: higher = more decisive.
 *   - `negativePatterns` subtract score when matched (disambiguators).
 *   - `extensionWeight` (in DetectOptions) controls how much a filename
 *     match counts relative to syntax patterns.
 */

export interface LanguageSignature {
	/** Canonical language id, e.g. "typescript" */
	id: string;
	/** Human-readable display name */
	name: string;
	/**
	 * File extensions associated with this language, WITHOUT the dot
	 * (e.g. "ts", "tsx"), or an exact filename for extensionless
	 * conventions (e.g. "Dockerfile", "Makefile" — kept case-sensitive
	 * since that's how those are conventionally written). Dotted
	 * extensions are matched case-insensitively.
	 */
	extensions: string[];
	/** Positive signal patterns with weights */
	patterns: Array<{ regex: RegExp; weight: number; maxMatches?: number }>;
	/** Patterns that, if matched, reduce score (helps disambiguate close languages) */
	negativePatterns?: Array<{ regex: RegExp; weight: number; maxMatches?: number }>;
}

export interface LanguageScore {
	id: string;
	name: string;
	/** Total score: syntax score + extension bonus (if a filename was provided) */
	score: number;
	/** Score contributed by regex syntax patterns alone */
	syntaxScore: number;
	/** Score contributed by filename/extension match alone */
	extensionScore: number;
	/** Primary file extension for this language, for display purposes */
	fileExt: string;
}

export interface DetectOptions {
	/**
	 * Optional filename or path, e.g. "getMe.ts" or "src/lib/getMe.ts".
	 * When provided, the matching language's extension gets a score
	 * bonus controlled by `extensionWeight`. This is the strongest
	 * signal available short of an explicit language tag — use it
	 * whenever you have it.
	 */
	filename?: string;
	/** Restrict scoring to this subset of language ids. */
	candidates?: string[];
	/**
	 * How much weight an exact filename/extension match contributes,
	 * relative to the regex pattern weights used elsewhere in this file
	 * (which mostly range 0.5–9). Default: 6 — roughly on par with one
	 * strong syntax signal. This is deliberately moderate, not dominant:
	 * a correct extension should comfortably win when content has weak
	 * or no syntax signal (e.g. an empty or near-empty file), but a
	 * WRONG extension (mislabeled, renamed, or copy-pasted into the
	 * wrong file) should still be overridden by a few solid syntax
	 * matches for the actual language. If you trust filenames
	 * completely in your context (e.g. you control the upload pipeline
	 * and extensions are never wrong), you can raise this value.
	 */
	extensionWeight?: number;
}

export interface DetectionResult {
	/** Best-guess language id, or null if nothing scored above threshold */
	language: string | null;
	/** Human-readable name of the best guess */
	languageName: string | null;
	/** Normalized confidence 0-1 (relative margin over runner-up, not a probability) */
	confidence: number;
	/** Raw total score for the winning language */
	rawScore: number;
	/** File extension for the winning language */
	fileExt: string | null;
	/** Whether the filename hint's extension agreed with the winning language */
	extensionMatched: boolean;
	/** All language scores, sorted descending, for inspection/debugging */
	scores: LanguageScore[];
}

export class LanguageDetector {
	private signatures: LanguageSignature[];

	constructor(customSignatures?: LanguageSignature[]) {
		this.signatures = customSignatures ?? LanguageDetector.defaultSignatures();
	}

	/** Register or override a language signature at runtime. */
	public registerLanguage(signature: LanguageSignature): void {
		const idx = this.signatures.findIndex((s) => s.id === signature.id);
		if (idx >= 0) {
			this.signatures[idx] = signature;
		} else {
			this.signatures.push(signature);
		}
	}

	/** Remove a language from the candidate pool. */
	public removeLanguage(id: string): void {
		this.signatures = this.signatures.filter((s) => s.id !== id);
	}

	/** List all registered language ids. */
	public listLanguageIds(): string[] {
		return this.signatures.map((s) => s.id);
	}

	/** List all registered language signatures. */
	public listLanguages(): LanguageSignature[] {
		return this.signatures;
	}

	/**
	 * Extracts normalized extension tokens from a filename or path.
	 * Returns both the bare filename (for conventions like "Dockerfile")
	 * and the lowercased dotted extension (e.g. "ts"), when present.
	 */
	private static extractExtensionTokens(filename: string): string[] {
		const base = filename.split(/[/\\]/).pop() ?? filename;
		const tokens: string[] = [base];

		const dotIdx = base.lastIndexOf('.');
		if (dotIdx > 0 && dotIdx < base.length - 1) {
			tokens.push(base.slice(dotIdx + 1).toLowerCase());
		}
		return tokens;
	}

	/**
	 * Detect the language of a code snippet, optionally combining
	 * regex syntax scoring with a filename/extension hint.
	 *
	 * @param code The source code to analyze.
	 * @param options Optional filename hint, candidate restriction, and extension weight.
	 */
	public detect(code: string, options?: DetectOptions): DetectionResult {
		const { filename, candidates, extensionWeight = 6 } = options ?? {};

		const pool = candidates
			? this.signatures.filter((s) => candidates.includes(s.id))
			: this.signatures;

		const extTokens = filename ? LanguageDetector.extractExtensionTokens(filename) : [];

		const scores: LanguageScore[] = pool.map((sig) => {
			let syntaxScore = 0;

			for (const p of sig.patterns) {
				const matches = code.match(new RegExp(p.regex.source, addGlobalFlag(p.regex)));
				if (matches) {
					// Diminishing returns per repeated match to avoid one pattern
					// dominating, unless the pattern explicitly opts into a higher
					// cap via maxMatches (used for signals that should legitimately
					// scale with file size, e.g. JSON key:value density).
					syntaxScore += p.weight * Math.min(matches.length, p.maxMatches ?? 3);
				}
			}

			if (sig.negativePatterns) {
				for (const p of sig.negativePatterns) {
					const matches = code.match(new RegExp(p.regex.source, addGlobalFlag(p.regex)));
					if (matches) {
						syntaxScore -= p.weight * Math.min(matches.length, p.maxMatches ?? 3);
					}
				}
			}
			syntaxScore = Math.max(syntaxScore, 0);

			let extensionScore = 0;
			if (extTokens.length > 0) {
				const isMatch = sig.extensions.some((sigExt) => {
					// Bare-filename conventions (Dockerfile, Makefile) start
					// with an uppercase letter and contain no dot — match
					// case-sensitively and exactly. Everything else is a
					// dotted extension — match case-insensitively.
					const isBareFilenameConvention = /^[A-Z]/.test(sigExt) && !sigExt.includes('.');
					return extTokens.some((tok) =>
						isBareFilenameConvention ? tok === sigExt : tok.toLowerCase() === sigExt.toLowerCase(),
					);
				});
				if (isMatch) {
					extensionScore = extensionWeight;
				}
			}

			return {
				id: sig.id,
				name: sig.name,
				score: syntaxScore + extensionScore,
				syntaxScore,
				extensionScore,
				fileExt: sig.extensions[0],
			};
		});

		scores.sort((a, b) => b.score - a.score);

		const top = scores[0];
		const runnerUp = scores[1];

		if (!top || top.score === 0) {
			return {
				language: null,
				languageName: null,
				confidence: 0,
				rawScore: 0,
				fileExt: null,
				extensionMatched: false,
				scores,
			};
		}

		// Confidence = relative margin between winner and runner-up.
		// 1.0 means winner is far ahead; near 0 means it's a close/uncertain call.
		const margin = runnerUp ? (top.score - runnerUp.score) / top.score : 1;
		const confidence = Math.max(0, Math.min(1, margin));

		return {
			language: top.id,
			languageName: top.name,
			confidence,
			rawScore: top.score,
			fileExt: top.fileExt,
			extensionMatched: top.extensionScore > 0,
			scores,
		};
	}

	/** Default built-in signature set covering common languages. */
	public static defaultSignatures(): LanguageSignature[] {
		return [
			{
				id: 'typescript',
				name: 'TypeScript',
				extensions: ['ts', 'tsx'],
				patterns: [
					{ regex: /\binterface\s+\w+\s*{/, weight: 5 },
					{ regex: /:\s*(string|number|boolean|void|any|unknown|never)\b/, weight: 4 },
					{ regex: /\btype\s+\w+\s*=/, weight: 4 },
					{ regex: /<\w+>\(/, weight: 2 },
					{ regex: /\bimport\s+type\b/, weight: 5 },
					{ regex: /\bas\s+(const|unknown|\w+)\b/, weight: 3 },
					{ regex: /\benum\s+\w+\s*{/, weight: 4 },
					{ regex: /\bimport\s*{[^}]*}\s*from\s*['"]/, weight: 2 },
					{ regex: /\bexport\s+(const|function|class|default|interface|type)\b/, weight: 2 },
					{ regex: /=>\s*{?/, weight: 1 },
					{ regex: /\basync\s+function\b|\basync\s*\(/, weight: 1 },
					{ regex: /\?\s*:/, weight: 2 },
					{ regex: /\$\{[^}]*\}/, weight: 1 },
				],
				negativePatterns: [{ regex: /\bfunc\s+\w+\(/, weight: 3 }],
			},
			{
				id: 'javascript',
				name: 'JavaScript',
				extensions: ['js', 'jsx', 'mjs', 'cjs'],
				patterns: [
					{ regex: /\bconst\s+\w+\s*=|\blet\s+\w+\s*=|\bvar\s+\w+\s*=/, weight: 0.5 },
					{ regex: /\bfunction\s*\w*\s*\(/, weight: 0.5 },
					{ regex: /=>\s*{?/, weight: 0.5 },
					{ regex: /\brequire\(['"]/, weight: 3 },
					{ regex: /\bmodule\.exports\b/, weight: 4 },
					{ regex: /\bconsole\.(log|error|warn)\(/, weight: 0.5 },
					{ regex: /\bimport\s*{[^}]*}\s*from\s*['"]/, weight: 0.5 },
					{ regex: /\$\{[^}]*\}/, weight: 0.5 },
					{ regex: /\bdocument\.(getElementById|querySelector)\(/, weight: 3 },
				],
				negativePatterns: [
					{ regex: /:\s*(string|number|boolean|void|any|unknown|never)\b/, weight: 5 },
					{ regex: /\binterface\s+\w+\s*{/, weight: 5 },
					{ regex: /\bimport\s+type\b/, weight: 5 },
					{ regex: /\btype\s+\w+\s*=/, weight: 4 },
					{ regex: /\benum\s+\w+\s*{/, weight: 4 },
				],
			},
			{
				id: 'python',
				name: 'Python',
				extensions: ['py', 'pyw'],
				patterns: [
					{ regex: /\bdef\s+\w+\(.*\)\s*:/, weight: 5 },
					{ regex: /\bself\b/, weight: 2 },
					{ regex: /^\s*import\s+\w+/m, weight: 3 },
					{ regex: /^\s*from\s+\w+\s+import\b/m, weight: 4 },
					{ regex: /\belif\b/, weight: 5 },
					{ regex: /:\s*$/m, weight: 1 },
					{ regex: /\bprint\(/, weight: 2 },
					{ regex: /\b__init__\b/, weight: 5 },
					{ regex: /\blambda\s+\w*\s*:/, weight: 4 },
					{ regex: /^\s*#.*$/m, weight: 0.5 },
				],
			},
			{
				id: 'java',
				name: 'Java',
				extensions: ['java'],
				patterns: [
					{ regex: /\bpublic\s+class\s+\w+/, weight: 5 },
					{ regex: /\bpublic\s+static\s+void\s+main\s*\(/, weight: 6 },
					{ regex: /\bSystem\.out\.println\(/, weight: 5 },
					{ regex: /\bprivate\s+\w+\s+\w+\s*\(/, weight: 2 },
					{ regex: /\bimport\s+java\./, weight: 6 },
					{ regex: /\b@Override\b/, weight: 3 },
					{ regex: /\bnew\s+\w+\(.*\);/, weight: 1 },
				],
			},
			{
				id: 'csharp',
				name: 'C#',
				extensions: ['cs'],
				patterns: [
					{ regex: /\bnamespace\s+\w+/, weight: 5 },
					{ regex: /\busing\s+System\b/, weight: 5 },
					{ regex: /\bConsole\.WriteLine\(/, weight: 5 },
					{ regex: /\bpublic\s+class\s+\w+/, weight: 3 },
					{ regex: /\bvar\s+\w+\s*=/, weight: 1 },
					{ regex: /\basync\s+Task\b/, weight: 4 },
					{ regex: /\[\w+\]\s*$/m, weight: 1 },
				],
			},
			{
				id: 'go',
				name: 'Go',
				extensions: ['go'],
				patterns: [
					{ regex: /\bfunc\s+\w+\(/, weight: 4 },
					{ regex: /\bpackage\s+\w+/, weight: 6 },
					{ regex: /:=/, weight: 3 },
					{ regex: /\bfmt\.(Println|Printf|Sprintf)\(/, weight: 5 },
					{ regex: /\bgo\s+func\s*\(/, weight: 5 },
					{ regex: /\bdefer\s+\w+/, weight: 4 },
					{ regex: /\bimport\s*\(/, weight: 2 },
				],
			},
			{
				id: 'rust',
				name: 'Rust',
				extensions: ['rs'],
				patterns: [
					{ regex: /\bfn\s+\w+\(/, weight: 4 },
					{ regex: /\blet\s+mut\b/, weight: 5 },
					{ regex: /::</, weight: 3 },
					{ regex: /\bimpl\s+\w+/, weight: 4 },
					{ regex: /\bpub\s+(fn|struct|enum)\b/, weight: 4 },
					{ regex: /\bmatch\s+\w+\s*{/, weight: 3 },
					{ regex: /\bunwrap\(\)/, weight: 4 },
					{ regex: /!\s*\(/, weight: 1 },
					{ regex: /&str\b|&mut\b/, weight: 4 },
				],
			},
			{
				id: 'c',
				name: 'C',
				extensions: ['c', 'h'],
				patterns: [
					{ regex: /#include\s*<\w+\.h>/, weight: 6 },
					{ regex: /\bint\s+main\s*\(/, weight: 5 },
					{ regex: /\bprintf\(/, weight: 4 },
					{ regex: /\bmalloc\(|\bfree\(/, weight: 4 },
					{ regex: /\bstruct\s+\w+\s*{/, weight: 2 },
				],
				negativePatterns: [
					{ regex: /\bclass\s+\w+/, weight: 3 },
					{ regex: /\bstd::/, weight: 4 },
				],
			},
			{
				id: 'cpp',
				name: 'C++',
				extensions: ['cpp', 'cc', 'hpp'],
				patterns: [
					{ regex: /#include\s*<\w+>/, weight: 4 },
					{ regex: /\bstd::/, weight: 5 },
					{ regex: /\bcout\s*<<|\bcin\s*>>/, weight: 6 },
					{ regex: /\btemplate\s*<.*>/, weight: 5 },
					{ regex: /\bclass\s+\w+\s*{/, weight: 2 },
					{ regex: /\bnamespace\s+\w+\s*{/, weight: 3 },
					{ regex: /::\w+\(/, weight: 2 },
				],
			},
			{
				id: 'ruby',
				name: 'Ruby',
				extensions: ['rb'],
				patterns: [
					{ regex: /\bdef\s+\w+(\(.*\))?\s*$/m, weight: 4 },
					{ regex: /\bend\s*$/m, weight: 2 },
					{ regex: /\bputs\s+/, weight: 4 },
					{ regex: /\bdo\s*\|\w+\|/, weight: 5 },
					{ regex: /:\w+\s*=>/, weight: 3 },
					{ regex: /\battr_accessor\b/, weight: 6 },
					{ regex: /\brequire\s+['"]/, weight: 2 },
					{ regex: /@\w+/, weight: 1 },
				],
			},
			{
				id: 'php',
				name: 'PHP',
				extensions: ['php'],
				patterns: [
					{ regex: /<\?php/, weight: 8 },
					{ regex: /\$\w+\s*=/, weight: 2 },
					{ regex: /\becho\s+/, weight: 3 },
					{ regex: /\bfunction\s+\w+\(/, weight: 1 },
					{ regex: /->\w+\(/, weight: 2 },
					{ regex: /\bnamespace\s+\w+;/, weight: 3 },
				],
			},
			{
				id: 'swift',
				name: 'Swift',
				extensions: ['swift'],
				patterns: [
					{ regex: /\bfunc\s+\w+\(/, weight: 3 },
					{ regex: /\bvar\s+\w+\s*:\s*\w+/, weight: 2 },
					{ regex: /\blet\s+\w+\s*:\s*\w+/, weight: 2 },
					{ regex: /\bguard\s+let\b/, weight: 6 },
					{ regex: /\bimport\s+(UIKit|SwiftUI|Foundation)\b/, weight: 6 },
					{ regex: /\bstruct\s+\w+\s*:\s*\w+/, weight: 3 },
					{ regex: /\bprint\(/, weight: 1 },
				],
			},
			{
				id: 'kotlin',
				name: 'Kotlin',
				extensions: ['kt', 'kts'],
				patterns: [
					{ regex: /\bfun\s+\w+\(/, weight: 5 },
					{ regex: /\bval\s+\w+\s*=/, weight: 3 },
					{ regex: /\bvar\s+\w+\s*:\s*\w+/, weight: 2 },
					{ regex: /\bdata\s+class\s+\w+/, weight: 6 },
					{ regex: /\bcompanion\s+object\b/, weight: 6 },
					{ regex: /\bprintln\(/, weight: 1 },
				],
			},
			{
				id: 'dart',
				name: 'Dart',
				extensions: ['dart'],
				patterns: [
					{ regex: /\bvoid\s+main\s*\(\)\s*{/, weight: 5 },
					{ regex: /\bWidget\s+build\s*\(/, weight: 7 },
					{ regex: /\bStatelessWidget\b|\bStatefulWidget\b/, weight: 7 },
					{ regex: /\bfinal\s+\w+\s*=/, weight: 2 },
					{ regex: /\bimport\s+'package:/, weight: 6 },
					{ regex: /@override\b/, weight: 2 },
				],
			},
			{
				id: 'scala',
				name: 'Scala',
				extensions: ['scala'],
				patterns: [
					{ regex: /\bdef\s+\w+\(.*\)\s*:\s*\w+\s*=/, weight: 4 },
					{ regex: /\bobject\s+\w+\s+extends\b/, weight: 6 },
					{ regex: /\bcase\s+class\s+\w+/, weight: 6 },
					{ regex: /\bval\s+\w+\s*=/, weight: 1 },
					{ regex: /\bmatch\s*{/, weight: 2 },
				],
			},
			{
				id: 'haskell',
				name: 'Haskell',
				extensions: ['hs'],
				patterns: [
					{ regex: /^\s*module\s+\w+\s+where/m, weight: 7 },
					{ regex: /::\s*\w+\s*->/, weight: 6 },
					{ regex: /\bdata\s+\w+\s*=/, weight: 4 },
					{ regex: /\bimport\s+Data\./, weight: 5 },
					{ regex: /^\s*\w+\s*::\s*/m, weight: 3 },
				],
			},
			{
				id: 'elixir',
				name: 'Elixir',
				extensions: ['ex', 'exs'],
				patterns: [
					{ regex: /\bdefmodule\s+\w+\s+do\b/, weight: 8 },
					{ regex: /\bdef\s+\w+(\(.*\))?\s+do\b/, weight: 6 },
					{ regex: /\b\|>/, weight: 4 },
					{ regex: /\bIO\.puts\b/, weight: 6 },
					{ regex: /:\w+,/, weight: 1 },
				],
			},
			{
				id: 'erlang',
				name: 'Erlang',
				extensions: ['erl'],
				patterns: [
					{ regex: /^-module\(\w+\)\./m, weight: 8 },
					{ regex: /^-export\(\[/m, weight: 6 },
					{ regex: /\bio:format\(/, weight: 6 },
				],
			},
			{
				id: 'perl',
				name: 'Perl',
				extensions: ['pl', 'pm'],
				patterns: [
					{ regex: /\buse\s+strict\b/, weight: 6 },
					{ regex: /\bmy\s+\$\w+\s*=/, weight: 5 },
					{ regex: /\$\w+\s*=~/, weight: 5 },
					{ regex: /\bprint\s+["']/, weight: 1 },
					{ regex: /\bsub\s+\w+\s*{/, weight: 3 },
				],
			},
			{
				id: 'lua',
				name: 'Lua',
				extensions: ['lua'],
				patterns: [
					{ regex: /\blocal\s+\w+\s*=/, weight: 4 },
					{ regex: /\bfunction\s+\w+\(.*\)/, weight: 2 },
					{ regex: /\bend\s*$/m, weight: 1 },
					{ regex: /\brequire\(['"]/, weight: 1 },
					{ regex: /\bprint\(/, weight: 1 },
					{ regex: /\bnil\b/, weight: 3 },
				],
			},
			{
				id: 'r',
				name: 'R',
				extensions: ['r'],
				patterns: [
					{ regex: /<-\s*function\s*\(/, weight: 7 },
					{ regex: /\blibrary\(\w+\)/, weight: 6 },
					{ regex: /\w+\s*<-\s*/, weight: 3 },
					{ regex: /\bdata\.frame\(/, weight: 6 },
				],
			},
			{
				id: 'matlab',
				name: 'MATLAB',
				extensions: ['m'],
				patterns: [
					{ regex: /^\s*function\s+\[?[\w,\s]*\]?\s*=\s*\w+\(/m, weight: 6 },
					{ regex: /\bend\s*$/m, weight: 1 },
					{ regex: /\bdisp\(/, weight: 4 },
					{ regex: /%.*$/m, weight: 0.5 },
				],
			},
			{
				id: 'sql',
				name: 'SQL',
				extensions: ['sql'],
				patterns: [
					{ regex: /\bSELECT\s+.*\bFROM\b/i, weight: 6 },
					{ regex: /\bINSERT\s+INTO\b/i, weight: 6 },
					{ regex: /\bCREATE\s+TABLE\b/i, weight: 6 },
					{ regex: /\bWHERE\b/i, weight: 2 },
					{ regex: /\bJOIN\b/i, weight: 3 },
					{ regex: /\bUPDATE\s+\w+\s+SET\b/i, weight: 6 },
				],
			},
			{
				id: 'html',
				name: 'HTML',
				extensions: ['html', 'htm'],
				patterns: [
					{ regex: /<!DOCTYPE\s+html>/i, weight: 8 },
					{ regex: /<html[\s>]/i, weight: 5 },
					{ regex: /<div[\s>]|<span[\s>]/i, weight: 2 },
					{ regex: /<\/\w+>/, weight: 1 },
					{ regex: /<head>|<body>/i, weight: 4 },
				],
			},
			{
				id: 'css',
				name: 'CSS',
				extensions: ['css'],
				patterns: [
					{ regex: /[.#]?[\w-]+\s*{[^}]*:[^}]*}/, weight: 3 },
					{ regex: /@media\s*\(/, weight: 6 },
					{ regex: /:\s*[\w#-]+;/, weight: 1 },
					{ regex: /\b(margin|padding|color|display|flex|grid)\s*:/, weight: 2 },
				],
				negativePatterns: [{ regex: /\bfunction\b|\bconst\b/, weight: 4 }],
			},
			{
				id: 'scss',
				name: 'SCSS',
				extensions: ['scss'],
				patterns: [
					{ regex: /\$[\w-]+\s*:/, weight: 5 },
					{ regex: /@mixin\s+[\w-]+/, weight: 7 },
					{ regex: /@include\s+[\w-]+/, weight: 6 },
					{ regex: /&:\w+/, weight: 4 },
				],
			},
			{
				id: 'json',
				name: 'JSON',
				extensions: ['json'],
				patterns: [
					{ regex: /^\s*[{[]/, weight: 3 },
					// Use a high cap here (not the default 3) since this is JSON's
					// single most reliable signal and should scale with file size —
					// a 50-line JSON file and a 5000-line one are both "clearly
					// JSON", and the latter has proportionally more key:value pairs.
					{ regex: /"[\w-]+"\s*:\s*("|-?\d|true|false|null|\[|\{)/, weight: 4, maxMatches: 40 },
				],
				negativePatterns: [
					// Real code comment markers: "//" or "/*" preceded by
					// line-start/whitespace/brace, NOT preceded by a letter or
					// colon — this avoids matching the "//" inside "https://..."
					// URLs, which are extremely common inside real-world JSON
					// string values and previously caused JSON files full of
					// URLs to be misdetected as other languages entirely.
					{ regex: /(^|[\s{,])\/\/(?!\/)/m, weight: 4 },
					{ regex: /\bfunction\s*\(|\bconst\s+\w+\s*=|\bimport\s*{/, weight: 5 },
				],
			},
			{
				id: 'yaml',
				name: 'YAML',
				extensions: ['yml', 'yaml'],
				patterns: [
					{ regex: /^\s*\w[\w-]*\s*:\s*$/m, weight: 3 },
					{ regex: /^\s*-\s+\w+/m, weight: 2 },
					{ regex: /^---/m, weight: 5 },
				],
				negativePatterns: [{ regex: /[{};]/, weight: 2 }],
			},
			{
				id: 'xml',
				name: 'XML',
				extensions: ['xml'],
				patterns: [
					{ regex: /<\?xml\s+version/i, weight: 8 },
					{ regex: /<\/\w+>/, weight: 1 },
					{ regex: /<\w+\s+xmlns/, weight: 5 },
				],
			},
			{
				id: 'markdown',
				name: 'Markdown',
				extensions: ['md'],
				patterns: [
					{ regex: /^#{1,6}\s+\w+/m, weight: 5 },
					{ regex: /^\s*[-*]\s+\w+/m, weight: 2 },
					{ regex: /\[.+\]\(.+\)/, weight: 4 },
					{ regex: /^```/m, weight: 3 },
				],
			},
			{
				id: 'bash',
				name: 'Bash/Shell',
				extensions: ['sh', 'bash'],
				patterns: [
					{ regex: /^#!\/bin\/(ba)?sh/, weight: 8 },
					{ regex: /\becho\s+["$]/, weight: 2 },
					{ regex: /\bif\s*\[\s*.*\s*\]\s*;\s*then\b/, weight: 6 },
					{ regex: /\$\{?\w+\}?/, weight: 1 },
					{ regex: /\bfi\s*$/m, weight: 3 },
				],
			},
			{
				id: 'powershell',
				name: 'PowerShell',
				extensions: ['ps1'],
				patterns: [
					{ regex: /\$\w+\s*=/, weight: 2 },
					{ regex: /\bWrite-Host\b/, weight: 7 },
					{ regex: /\bGet-\w+\b/, weight: 5 },
					{ regex: /\bforeach\s*\(\$\w+\s+in\b/, weight: 6 },
				],
			},
			{
				id: 'dockerfile',
				name: 'Dockerfile',
				extensions: ['Dockerfile'],
				patterns: [
					{ regex: /^FROM\s+[\w./:-]+(\s+AS\s+\w+)?\s*$/m, weight: 8 },
					{ regex: /^RUN\s+/m, weight: 4 },
					{ regex: /^COPY\s+\S+\s+\S+/m, weight: 4 },
					{ regex: /^CMD\s*\[/m, weight: 6 },
					{ regex: /^EXPOSE\s+\d+/m, weight: 6 },
					{ regex: /^ENTRYPOINT\s*\[/m, weight: 6 },
					{ regex: /^WORKDIR\s+\S+/m, weight: 5 },
				],
				negativePatterns: [
					{ regex: /\bSELECT\b|\bFROM\s+\w+(\.\w+)?\s*(\r?\n|WHERE|JOIN|;)/i, weight: 8 },
				],
			},
			{
				id: 'graphql',
				name: 'GraphQL',
				extensions: ['graphql', 'gql'],
				patterns: [
					{ regex: /\btype\s+\w+\s*{/, weight: 4 },
					{ regex: /\bquery\s+\w*\s*{/, weight: 5 },
					{ regex: /\bmutation\s+\w*\s*{/, weight: 6 },
					{ regex: /\bfragment\s+\w+\s+on\s+\w+/, weight: 7 },
				],
				negativePatterns: [{ regex: /\bfunction\b|\bconst\b/, weight: 4 }],
			},
			{
				id: 'objectivec',
				name: 'Objective-C',
				extensions: ['m', 'h'],
				patterns: [
					{ regex: /@interface\s+\w+/, weight: 7 },
					{ regex: /@implementation\s+\w+/, weight: 7 },
					{ regex: /\[\w+\s+\w+\]/, weight: 3 },
					{ regex: /\bNSLog\(/, weight: 5 },
				],
			},
			{
				id: 'groovy',
				name: 'Groovy',
				extensions: ['groovy'],
				patterns: [
					{ regex: /\bdef\s+\w+\s*\(/, weight: 3 },
					{ regex: /\bprintln\s+/, weight: 2 },
					{ regex: /\bclosure\b/, weight: 4 },
				],
			},
			{
				id: 'clojure',
				name: 'Clojure',
				extensions: ['clj'],
				patterns: [
					{ regex: /\(defn\s+\w+/, weight: 7 },
					{ regex: /\(ns\s+\w+/, weight: 7 },
					{ regex: /\(let\s*\[/, weight: 5 },
					{ regex: /\(println\s+/, weight: 4 },
				],
			},
			{
				id: 'fsharp',
				name: 'F#',
				extensions: ['fs'],
				patterns: [
					{ regex: /\blet\s+\w+\s*=/, weight: 2 },
					{ regex: /\bmodule\s+\w+/, weight: 3 },
					{ regex: /\bopen\s+System\b/, weight: 5 },
					{ regex: /->\s*$/m, weight: 2 },
					{ regex: /\bprintfn\s+["']/, weight: 7 },
				],
			},
			{
				id: 'julia',
				name: 'Julia',
				extensions: ['jl'],
				patterns: [
					{ regex: /\bfunction\s+\w+\(.*\)\s*$/m, weight: 4 },
					{ regex: /\bend\s*$/m, weight: 1 },
					{ regex: /\bprintln\(/, weight: 2 },
					{ regex: /::\w+\b/, weight: 2 },
					{ regex: /\busing\s+\w+/, weight: 3 },
				],
			},
			{
				id: 'zig',
				name: 'Zig',
				extensions: ['zig'],
				patterns: [
					{ regex: /\bpub\s+fn\s+\w+\(/, weight: 7 },
					{ regex: /\bconst\s+\w+\s*=\s*@import\(/, weight: 8 },
					{ regex: /\btry\s+\w+\(/, weight: 2 },
				],
			},
			{
				id: 'svelte',
				name: 'Svelte',
				extensions: ['svelte'],
				patterns: [
					{ regex: /<script[^>]*lang=["'](ts|js|typescript|javascript)["'][^>]*>/, weight: 7 },
					{ regex: /<script[\s>]/, weight: 3 },
					{ regex: /\{#if\b|\{#each\b|\{#await\b|\{#key\b/, weight: 9 },
					{ regex: /\{\/if\}|\{\/each\}|\{\/await\}/, weight: 9 },
					{ regex: /\{:else\b|\{:then\b|\{:catch\b/, weight: 8 },
					{ regex: /\bexport\s+let\s+\w+/, weight: 6 },
					{ regex: /\$props\s*\(\s*\)/, weight: 9 },
					{ regex: /\$derived\s*\(/, weight: 9 },
					{ regex: /\$state\s*\(/, weight: 9 },
					{ regex: /\$effect\s*\(/, weight: 9 },
					{ regex: /\bbind:\w+/, weight: 8 },
					{ regex: /\bon:\w+=/, weight: 7 },
					{ regex: /<\/?[A-Z]\w*[\s>]/, weight: 1 },
					{ regex: /<style[\s>]/, weight: 2 },
				],
			},
			{
				id: 'vue',
				name: 'Vue',
				extensions: ['vue'],
				patterns: [
					{ regex: /<template>/, weight: 7 },
					{ regex: /\bv-(if|for|bind|model|on)=/, weight: 6 },
					{ regex: /<script\s+setup/, weight: 6 },
				],
			},
			{
				id: 'solidity',
				name: 'Solidity',
				extensions: ['sol'],
				patterns: [
					{ regex: /\bpragma\s+solidity\b/, weight: 8 },
					{ regex: /\bcontract\s+\w+\s*{/, weight: 7 },
					{ regex: /\bfunction\s+\w+\(.*\)\s*(public|private|external|internal)/, weight: 5 },
					{ regex: /\bmapping\s*\(/, weight: 6 },
				],
			},
			{
				id: 'toml',
				name: 'TOML',
				extensions: ['toml'],
				patterns: [
					{ regex: /^\[[\w.]+\]\s*$/m, weight: 6 },
					{ regex: /^\w[\w-]*\s*=\s*["'\d]/m, weight: 2 },
				],
			},
			{
				id: 'ini',
				name: 'INI',
				extensions: ['ini'],
				patterns: [
					{ regex: /^\[\w+\]\s*$/m, weight: 5 },
					{ regex: /^\w[\w-]*\s*=\s*.+$/m, weight: 1 },
				],
			},
			{
				id: 'protobuf',
				name: 'Protocol Buffers',
				extensions: ['proto'],
				patterns: [
					{ regex: /\bsyntax\s*=\s*["']proto[23]["'];/, weight: 8 },
					{ regex: /\bmessage\s+\w+\s*{/, weight: 7 },
					{ regex: /\brpc\s+\w+\(/, weight: 6 },
				],
			},
			{
				id: 'nim',
				name: 'Nim',
				extensions: ['nim'],
				patterns: [
					{ regex: /\bproc\s+\w+\(.*\)\s*:/, weight: 7 },
					{ regex: /\becho\s+/, weight: 2 },
					{ regex: /\bimport\s+\w+/, weight: 1 },
					{ regex: /\bvar\s+\w+\s*:\s*\w+/, weight: 2 },
				],
			},
			{
				id: 'crystal',
				name: 'Crystal',
				extensions: ['cr'],
				patterns: [
					{ regex: /\bdef\s+\w+(\(.*\))?\s*$/m, weight: 2 },
					{ regex: /\bputs\s+/, weight: 2 },
					{ regex: /\bend\s*$/m, weight: 1 },
					{ regex: /\b@\w+\s*:\s*\w+/, weight: 3 },
				],
			},
			{
				id: 'vb',
				name: 'Visual Basic .NET',
				extensions: ['vb'],
				patterns: [
					{ regex: /\bDim\s+\w+\s+As\b/, weight: 6 },
					{ regex: /\bSub\s+\w+\(/, weight: 5 },
					{ regex: /\bEnd\s+(Sub|Function|If|Class)\b/, weight: 5 },
					{ regex: /\bConsole\.WriteLine\(/, weight: 3 },
				],
			},
			{
				id: 'assembly',
				name: 'Assembly (x86)',
				extensions: ['asm', 's'],
				patterns: [
					// Require the instruction to start its own line (optionally
					// preceded by a label/indentation) and be followed by a
					// register, immediate (#/$), or memory operand — not just
					// any word. This avoids matching English words like "pop"
					// or "call" inside ordinary prose/tags/titles in non-code
					// text, where a bare "\bpop\s+\w+" would otherwise match
					// phrases like "pop jpop" or "give them a call now".
					{
						regex:
							/^\s*(mov|push|pop|jmp|call|ret|lea|add|sub|cmp|jne|je|xor)\s+(%?[a-z]{2,3}\d?\b|\$?-?0x[0-9a-f]+|#-?\d+|\[[^\]]+\])/im,
						weight: 6,
					},
					{ regex: /^\s*section\s+\.\w+/m, weight: 7 },
					{ regex: /^\s*global\s+\w+/m, weight: 6 },
					{ regex: /^\s*\.(text|data|bss)\b/m, weight: 6 },
				],
			},
			{
				id: 'makefile',
				name: 'Makefile',
				extensions: ['Makefile'],
				patterns: [
					{ regex: /^\w[\w.-]*\s*:\s*.*$/m, weight: 3 },
					{ regex: /^\t@?\w+/m, weight: 2 },
					{ regex: /\$\(\w+\)/, weight: 4 },
					{ regex: /^\.PHONY\s*:/m, weight: 7 },
				],
			},
		];
	}
}

/** Ensures a regex has the global flag set (needed to count multiple matches). */
function addGlobalFlag(regex: RegExp): string {
	return regex.flags.includes('g') ? regex.flags : regex.flags + 'g';
}

export default LanguageDetector;
