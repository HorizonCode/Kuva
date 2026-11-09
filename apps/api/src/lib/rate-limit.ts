export interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

/**
 * Small in-memory sliding-window limiter. Limits are per API instance; in a
 * multi-replica deployment each replica enforces its own share.
 */
export class RateLimiter {
	private readonly windows = new Map<string, number[]>();
	private readonly cleanup: ReturnType<typeof setInterval>;

	constructor() {
		this.cleanup = setInterval(() => this.prune(), 5 * 60_000);
		this.cleanup.unref?.();
	}

	check(key: string, limit: number, windowMs: number): RateLimitResult {
		const now = Date.now();
		const cutoff = now - windowMs;
		const hits = (this.windows.get(key) ?? []).filter((timestamp) => timestamp > cutoff);

		if (hits.length >= limit) {
			const oldest = hits[0] ?? now;
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
			};
		}

		hits.push(now);
		this.windows.set(key, hits);
		return { allowed: true, retryAfterSeconds: 0 };
	}

	private prune(): void {
		const cutoff = Date.now() - 60 * 60_000;
		for (const [key, hits] of this.windows) {
			const recent = hits.filter((timestamp) => timestamp > cutoff);
			if (recent.length === 0) this.windows.delete(key);
			else this.windows.set(key, recent);
		}
	}

	stop(): void {
		clearInterval(this.cleanup);
	}
}
