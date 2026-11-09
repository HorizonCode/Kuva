import { closeDatabase } from '@kuva/lib';
import { runMigrations } from '../db/migrate';

try {
	await runMigrations();
	console.log('[kuva] migrations applied');
} catch (error) {
	console.error('[kuva] migration failed', error);
	process.exitCode = 1;
} finally {
	await closeDatabase();
}
