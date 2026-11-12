import { createPostgresConnector } from '@kuva/postgres';
import { config } from '../env';
import * as schema from './schema';

/**
 * Bun's built-in SQL client manages the main pool. The LISTEN connection lives
 * in @kuva/realtime's bridge and is deliberately separate (max: 1, long lived).
 */
const connector = createPostgresConnector(config.databaseUrl, schema, {
	max: 10,
	idleTimeout: 30,
	connectionTimeout: 15,
});

export const sqlClient = connector.client;
export const db = connector.db;
export type Database = typeof db;

export async function closeDatabase(): Promise<void> {
	await connector.close();
}
