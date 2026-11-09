<script lang="ts">
	import { Loader2 } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import type * as Monaco from 'monaco-editor';
	import { monacoLanguageId } from './languages';
	import type { LineHighlight } from './line-highlights';
	import { KUVA_EDITOR_THEME } from './theme';

	let {
		value = $bindable(''),
		language = 'plaintext',
		readonly = false,
		height = '320px',
		paddingTop = 12,
		paddingBottom = 12,
		theme = KUVA_EDITOR_THEME,
		lineHighlights = [],
		onLineSelect,
		onLineClear,
		ariaLabel = 'Code editor',
	}: {
		value?: string;
		language?: string;
		readonly?: boolean;
		height?: string;
		paddingTop?: number;
		paddingBottom?: number;
		theme?: string;
		lineHighlights?: LineHighlight[];
		onLineSelect?: (start: number, end: number) => void;
		onLineClear?: () => void;
		ariaLabel?: string;
	} = $props();

	let host = $state<HTMLDivElement>();
	let monaco: typeof Monaco | undefined;
	let editor = $state<Monaco.editor.IStandaloneCodeEditor>();
	let model = $state<Monaco.editor.ITextModel>();
	let ready = $state(false);
	let failed = $state(false);
	let lineDecorations: Monaco.editor.IEditorDecorationsCollection | null = null;
	let anchorLine: number | null = null;
	let selectedStart: number | null = null;
	let selectedEnd: number | null = null;
	let dragging = false;
	let dragAnchor: number | null = null;
	let dragCurrentLine: number | null = null;
	let dragMoved = false;
	let dragClickOnSelected = false;

	let monacoLoader: Promise<typeof import('./monaco')> | undefined;

	function loadMonaco() {
		monacoLoader ??= import('./monaco').catch((error) => {
			monacoLoader = undefined;
			throw error;
		});
		return monacoLoader;
	}

	function applyLineRange(start: number, end: number): void {
		const nextStart = Math.min(start, end);
		const nextEnd = Math.max(start, end);
		if (selectedStart === nextStart && selectedEnd === nextEnd) return;
		selectedStart = nextStart;
		selectedEnd = nextEnd;
		onLineSelect?.(nextStart, nextEnd);
	}

	function lineNumberAtPoint(clientX: number, clientY: number): number | undefined {
		const currentEditor = editor;
		const currentMonaco = monaco;
		if (!currentEditor || !currentMonaco) return;
		const target = currentEditor.getTargetAtClientPoint(clientX, clientY);
		if (
			!target ||
			(target.type !== currentMonaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS &&
				target.type !== currentMonaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS)
		) {
			return;
		}
		return target.position?.lineNumber;
	}

	function finishLineDrag(clear: boolean): void {
		dragging = false;
		dragAnchor = null;
		dragCurrentLine = null;
		dragMoved = false;
		dragClickOnSelected = false;
		if (!clear) return;
		anchorLine = null;
		selectedStart = null;
		selectedEnd = null;
		onLineClear?.();
	}

	function onDragMove(event: MouseEvent): void {
		if (!dragging || dragAnchor === null) return;
		if ((event.buttons & 1) === 0) {
			finishLineDrag(false);
			return;
		}
		const lineNumber = lineNumberAtPoint(event.clientX, event.clientY);
		if (!lineNumber || lineNumber === dragCurrentLine) return;
		dragCurrentLine = lineNumber;
		if (lineNumber !== dragAnchor) dragMoved = true;
		applyLineRange(dragAnchor, lineNumber);
	}

	function onDragEnd(event: MouseEvent): void {
		if (!dragging) return;
		const lineNumber = lineNumberAtPoint(event.clientX, event.clientY);
		if (lineNumber && dragAnchor !== null) {
			dragCurrentLine = lineNumber;
			if (lineNumber !== dragAnchor) dragMoved = true;
			applyLineRange(dragAnchor, lineNumber);
		}
		finishLineDrag(dragClickOnSelected && !dragMoved && lineNumber === dragAnchor);
	}

	$effect(() => {
		const nextValue = value;
		const currentModel = model;
		if (!currentModel || currentModel.getValue() === nextValue) return;
		currentModel.setValue(nextValue);
	});

	$effect(() => {
		const nextLanguage = monacoLanguageId(language || 'plaintext');
		const currentModel = model;
		const currentMonaco = monaco;
		if (!currentModel || !currentMonaco) return;
		if (currentModel.getLanguageId() !== nextLanguage) {
			currentMonaco.editor.setModelLanguage(currentModel, nextLanguage);
		}
	});

	$effect(() => {
		const currentEditor = editor;
		if (!currentEditor) return;
		currentEditor.updateOptions({ readOnly: readonly });
	});

	$effect(() => {
		const currentEditor = editor;
		const currentMonaco = monaco;
		const highlights = lineHighlights;
		if (!currentEditor || !currentMonaco) return;

		lineDecorations?.clear();
		lineDecorations = null;
		if (!highlights?.length) return;

		lineDecorations = currentEditor.createDecorationsCollection(
			highlights.map((highlight) => ({
				range: new currentMonaco.Range(highlight.start, 1, highlight.end, 1),
				options: {
					isWholeLine: true,
					className: 'kuva-line-highlight',
					linesDecorationsClassName: 'kuva-line-highlight-gutter',
				},
			})),
		);

		currentEditor.revealLineInCenterIfOutsideViewport(
			highlights[0].start,
			currentMonaco.editor.ScrollType.Smooth,
		);
	});

	onMount(() => {
		let disposed = false;
		let teardown: (() => void) | undefined;

		void (async () => {
			try {
				const { monaco: monacoApi } = await loadMonaco();
				if (disposed) return;
				if (!host) return;

				const createdModel = monacoApi.editor.createModel(
					value,
					monacoLanguageId(language || 'plaintext'),
				);
				const createdEditor = monacoApi.editor.create(host, {
					theme,
					model: createdModel,
					readOnly: readonly,
					selectOnLineNumbers: !(onLineSelect || onLineClear),
					ariaLabel,
					automaticLayout: true,
					fontFamily: "'Space Mono', 'SF Mono', ui-monospace, Menlo, monospace",
					fontSize: 12,
					lineHeight: 22,
					lineNumbers: 'on',
					lineNumbersMinChars: 3,
					lineDecorationsWidth: 8,
					glyphMargin: false,
					folding: false,
					minimap: { enabled: false },
					renderLineHighlight: 'all',
					wordWrap: 'on',
					wrappingIndent: 'same',
					scrollBeyondLastLine: false,
					smoothScrolling: true,
					cursorBlinking: 'smooth',
					cursorSmoothCaretAnimation: 'on',
					padding: { top: paddingTop, bottom: paddingBottom },
					tabSize: 2,
					insertSpaces: true,
					contextmenu: true,
					stickyScroll: { enabled: false },
					guides: { indentation: false, bracketPairs: false },
					bracketPairColorization: { enabled: true },
					scrollbar: {
						verticalScrollbarSize: 8,
						horizontalScrollbarSize: 8,
						useShadows: false,
					},
					overviewRulerLanes: 0,
					hideCursorInOverviewRuler: true,
					overviewRulerBorder: false,
				});

				monaco = monacoApi;
				model = createdModel;
				editor = createdEditor;

				const subscriptions = [
					createdEditor.onDidChangeModelContent(() => {
						const nextValue = createdEditor.getValue();
						if (nextValue !== value) value = nextValue;
					}),
					createdEditor.onMouseDown((event) => {
						if (
							(!onLineSelect && !onLineClear) ||
							event.target.type !== monacoApi.editor.MouseTargetType.GUTTER_LINE_NUMBERS
						) {
							return;
						}

						const lineNumber = event.target.position?.lineNumber;
						if (!lineNumber) return;

						if (event.event.shiftKey && anchorLine !== null) {
							dragging = true;
							dragAnchor = anchorLine;
							dragCurrentLine = lineNumber;
							dragMoved = true;
							dragClickOnSelected = false;
							applyLineRange(anchorLine, lineNumber);
							return;
						}

						dragClickOnSelected =
							anchorLine === lineNumber &&
							selectedStart === lineNumber &&
							selectedEnd === lineNumber;
						anchorLine = lineNumber;
						dragging = true;
						dragAnchor = lineNumber;
						dragCurrentLine = lineNumber;
						dragMoved = false;
						applyLineRange(lineNumber, lineNumber);
					}),
				];

				const lineLinking = Boolean(onLineSelect || onLineClear);
				if (lineLinking) {
					window.addEventListener('mousemove', onDragMove);
					window.addEventListener('mouseup', onDragEnd);
				}

				teardown = () => {
					if (lineLinking) {
						window.removeEventListener('mousemove', onDragMove);
						window.removeEventListener('mouseup', onDragEnd);
					}
					for (const subscription of subscriptions) subscription.dispose();
					lineDecorations?.clear();
					createdEditor.dispose();
					createdModel.dispose();
				};
				ready = true;
			} catch (error) {
				console.error('[kuva] code editor failed to load', error);
				failed = true;
			}
		})();

		return () => {
			disposed = true;
			teardown?.();
		};
	});
</script>

<div class="editor-shell" style:height aria-busy={!ready && !failed}>
	{#if failed}
		<div class="editor-fallback">
			<p class="fallback-note">
				{#if readonly}
					Rich preview unavailable. Showing this paste as plain text.
				{:else}
					Rich editor unavailable. You can still edit the paste as plain text.
				{/if}
			</p>
			{#if readonly}
				<pre class="fallback-text">{value}</pre>
			{:else}
				<textarea class="fallback-input" bind:value aria-label={ariaLabel}></textarea>
			{/if}
		</div>
	{:else}
		<div class="kuva-editor editor-host" bind:this={host}></div>
		{#if !ready}
			<div class="editor-loading">
				<span class="loading-label">
					<span class="loading-icon" aria-hidden="true"><Loader2 size={14} /></span>
					Loading editor…
				</span>
			</div>
		{/if}
	{/if}
</div>

<style>
	.editor-shell {
		position: relative;
		overflow: hidden;
		background: var(--mantle, #141417);
	}

	.editor-host {
		width: 100%;
		height: 100%;
	}

	.editor-fallback {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		background: var(--mantle, #141417);
	}

	.fallback-note {
		margin: 0;
		border-bottom: 1px solid rgb(255 255 255 / 0.055);
		padding: 0.5rem 0.75rem;
		color: var(--overlay0, #7c7c86);
		font-size: 10px;
	}

	.fallback-text,
	.fallback-input {
		min-height: 0;
		flex: 1;
		padding: 1rem;
		color: var(--text, #f5f5f7);
		font-family: 'Space Mono', 'SF Mono', ui-monospace, Menlo, monospace;
		font-size: 12px;
		line-height: 1.5rem;
	}

	.fallback-text {
		margin: 0;
		overflow: auto;
		white-space: pre-wrap;
	}

	.fallback-input {
		resize: none;
		border: 0;
		background: transparent;
		outline: none;
	}

	.editor-loading {
		position: absolute;
		inset: 0;
		z-index: 10;
		display: grid;
		place-items: center;
		background: var(--mantle, #141417);
		color: var(--overlay0, #7c7c86);
		font-size: 10px;
	}

	.loading-label {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}

	.loading-icon {
		display: inline-flex;
		color: var(--mauve, #c9b8ff);
		animation: editor-spin 1s linear infinite;
	}

	@keyframes editor-spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* Monaco decorations and scrollbars live outside Svelte's scoped DOM. */
	:global(.kuva-line-highlight) {
		background: linear-gradient(90deg, rgba(201, 184, 255, 0.14), rgba(201, 184, 255, 0.045));
	}

	:global(.kuva-line-highlight-gutter) {
		border-left: 2px solid rgba(201, 184, 255, 0.72);
		background: rgba(201, 184, 255, 0.1);
	}

	:global(.kuva-editor .monaco-editor .scrollbar .slider) {
		border-radius: 999px;
	}
</style>
