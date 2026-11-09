import type { UploadDTO } from '@kuva/shared';

const VIEWER_PREFIX = {
	image: 'i',
	file: 'f',
	text: 'p',
	link: 'l',
} as const satisfies Record<UploadDTO['kind'], string>;

/** Canonical viewer URL shared by public visitors and the owner. */
export function viewerPath(upload: Pick<UploadDTO, 'kind' | 'shortId'>): string {
	return `/${VIEWER_PREFIX[upload.kind]}/${encodeURIComponent(upload.shortId)}`;
}
