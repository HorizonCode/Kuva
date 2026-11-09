/** Minimal host-side surface of the `docviewkit-viewer` custom element. */
export interface DocViewerOpenOptions {
	password?: string;
}

export interface DocViewerElement extends HTMLElement {
	config: Record<string, unknown>;
	readonly state: unknown;
	open(
		source: File | Blob | ArrayBuffer | Uint8Array,
		options?: DocViewerOpenOptions,
	): Promise<unknown>;
	close(): Promise<void>;
	destroy(): void;
}
