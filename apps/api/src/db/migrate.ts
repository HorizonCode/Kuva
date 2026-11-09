import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { fileURLToPath } from 'node:url';
import { db } from '@kuva/lib';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Applies all pending migrations. Safe to run on every startup. */
export async function runMigrations(): Promise<void> {
	await migrate(db, { migrationsFolder });
}
