export class ApiError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, message: string, code = 'api_error') {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.code = code;
	}
}

export function unauthorized(message = 'Authentication required.'): ApiError {
	return new ApiError(401, message, 'unauthorized');
}

export function forbidden(message = 'You do not have access to this resource.'): ApiError {
	return new ApiError(403, message, 'forbidden');
}

export function notFound(message = 'Not found.'): ApiError {
	return new ApiError(404, message, 'not_found');
}

function readErrorCode(value: unknown, depth = 0): string | undefined {
	if (depth > 3 || typeof value !== 'object' || value === null) return undefined;
	if (
		'code' in value &&
		typeof value.code === 'string' &&
		value.code !== 'ERR_POSTGRES_SERVER_ERROR'
	) {
		return value.code;
	}
	if ('errno' in value && (value.errno === '23505' || value.errno === 23505)) return '23505';
	if ('cause' in value) return readErrorCode(value.cause, depth + 1);
	return undefined;
}

/** PostgreSQL unique_violation, including wrapped Bun SQL errors. */
export function isUniqueViolation(error: unknown): boolean {
	return readErrorCode(error) === '23505';
}
