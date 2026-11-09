import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';

export interface PostgresConnectorOptions {
	/** Maximum number of connections in the Bun SQL pool. */
	max?: number;
	/** Close pooled connections that sit idle for this long. */
	idleTimeout?: number;
	/** Fail a connection attempt after this long. */
	connectionTimeout?: number;
}

/**
 * Builds the pooled Bun SQL client and its Drizzle wrapper. The schema is
 * injected so this connector does not depend on a particular application.
 */
export function createPostgresConnector<TSchema extends Record<string, unknown>>(
	url: string,
	schema: TSchema,
	options: PostgresConnectorOptions = {},
) {
	const client = new SQL(url, {
		max: options.max ?? 10,
		idleTimeout: options.idleTimeout ?? 30,
		connectionTimeout: options.connectionTimeout ?? 15,
	});

	return {
		client,
		db: drizzle({ client, schema }),
		close: () => client.close(),
	};
}
