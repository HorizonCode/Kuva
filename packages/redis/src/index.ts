import Redis, { type RedisOptions } from 'ioredis';

export type RedisConnectorOptions = RedisOptions;

/**
 * Builds an ioredis client with Kuva's reconnecting defaults. The URL is
 * injected so this connector does not depend on application configuration.
 */
export function createRedisClient(url: string, options: RedisConnectorOptions = {}): Redis {
	const client = new Redis(url, {
		lazyConnect: true,
		maxRetriesPerRequest: 3,
		connectTimeout: 5_000,
		...options,
	});

	client.on('error', (error) => {
		console.error(`[kuva] Dragonfly connection error: ${error.message}`);
	});

	return client;
}

/** Close a client without double-quitting one that already ended. */
export async function closeRedisClient(client: Redis): Promise<void> {
	if (client.status === 'end') return;
	await client.quit();
}
