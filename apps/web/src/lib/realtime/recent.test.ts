import { describe, expect, test } from 'bun:test';
import { mergeRecentUploads } from './recent';

interface TestUpload {
	id: string;
	name: string;
	createdAt: string;
}

describe('mergeRecentUploads', () => {
	test('keeps an upload recorded while the refresh request was in flight', () => {
		const existing: TestUpload = {
			id: 'existing',
			name: 'older.txt',
			createdAt: '2026-11-12T09:00:00.000Z',
		};
		const justFinished: TestUpload = {
			id: 'just-finished',
			name: 'new.txt',
			createdAt: '2026-11-12T09:01:00.000Z',
		};
		const previous = new Map([[existing.id, existing]]);

		const merged = mergeRecentUploads([existing], [existing, justFinished], previous);

		expect(merged.map((upload) => upload.id)).toEqual(['just-finished', 'existing']);
	});
});
