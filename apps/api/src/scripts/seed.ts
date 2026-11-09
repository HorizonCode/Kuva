import { sql } from 'drizzle-orm';
import { closeDatabase, db } from '@kuva/lib';
import { runMigrations } from '../db/migrate';
import { users } from '@kuva/lib';
import { config } from '@kuva/lib';
import { hashPassword, validatePassword, validateUsername } from '../lib/auth';

/**
 * Optional, non-destructive first-run seed for automated deployments.
 * It exits without changes whenever any user already exists.
 */
async function seed(): Promise<void> {
	await runMigrations();
	const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
	if (Number(row?.count ?? 0) > 0) {
		console.log('[kuva] users already exist; seed skipped');
		return;
	}

	const username = validateUsername(process.env.ADMIN_USERNAME ?? 'admin');
	const password = process.env.ADMIN_PASSWORD;
	if (!password) {
		throw new Error('ADMIN_PASSWORD is required when seeding. Set it in the environment.');
	}
	validatePassword(password);
	const passwordHash = await hashPassword(password);
	const [user] = await db
		.insert(users)
		.values({
			username,
			passwordHash,
			role: 'admin',
			quotaBytes: config.defaultQuotaBytes,
		})
		.returning();
	console.log(`[kuva] created administrator "${user?.username ?? username}"`);
}

try {
	await seed();
} catch (error) {
	console.error('[kuva] seed failed', error);
	process.exitCode = 1;
} finally {
	await closeDatabase();
}
