/**
 * Eden's WebSocket wrapper parses ISO timestamp strings into Date objects
 * before the app sees them. Shared realtime schemas and DTOs use ISO strings,
 * so every event containing a timestamp would otherwise fail validation.
 */
export function normalizeRealtimeMessage(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) return value.map(normalizeRealtimeMessage);
	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, child]) => [key, normalizeRealtimeMessage(child)]),
		);
	}
	return value;
}
