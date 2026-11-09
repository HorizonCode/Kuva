export interface LineHighlight {
	start: number;
	end: number;
}

/** Parse a `#L12` or `#L12-L18` hash into a normalized line range. */
export function parseLineHighlights(hash: string): LineHighlight[] | undefined {
	const match = /^#L(\d+)(?:-L?(\d+))?$/i.exec(hash);
	if (!match) return undefined;

	const start = Number(match[1]);
	const end = Number(match[2] ?? match[1]);
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
		return undefined;
	}

	return [{ start: Math.min(start, end), end: Math.max(start, end) }];
}

export function lineHighlightHash(start: number, end: number): string {
	return `#L${start}${start === end ? '' : `-L${end}`}`;
}
