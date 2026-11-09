/**
 * ID helpers: UUIDv7 primary keys, short public IDs and URL-safe secrets.
 * Implemented locally so the API has no extra runtime dependency for IDs.
 */

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function randomBytes(length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return bytes;
}

function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** UUIDv7: 48-bit Unix ms timestamp followed by cryptographically random bits. */
export function uuidv7(now = Date.now()): string {
	const bytes = randomBytes(16);
	let timestamp = BigInt(now);
	for (let index = 5; index >= 0; index -= 1) {
		bytes[index] = Number(timestamp & 0xffn);
		timestamp >>= 8n;
	}
	// Version 7 in the high nibble of byte 6, RFC 4122 variant in byte 8.
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

	const parts = [
		hex(bytes.subarray(0, 4)),
		hex(bytes.subarray(4, 6)),
		hex(bytes.subarray(6, 8)),
		hex(bytes.subarray(8, 10)),
		hex(bytes.subarray(10, 16)),
	];
	return parts.join('-');
}

export function isUuidV7(value: string): boolean {
	return UUID_V7_RE.test(value);
}

export function randomToken(byteLength = 32): string {
	return Buffer.from(randomBytes(byteLength)).toString('base64url');
}

export function randomShortId(alphabet: string, length: number): string {
	const bytes = randomBytes(length);
	let id = '';
	for (let index = 0; index < length; index += 1) {
		id += alphabet[(bytes[index] ?? 0) % alphabet.length];
	}
	return id;
}

export function timingSafeEqualHex(left: string, right: string): boolean {
	if (left.length !== right.length) return false;
	let mismatch = left.length === 0 ? 1 : 0;
	for (let index = 0; index < left.length; index += 1) {
		mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
	}
	return mismatch === 0;
}
