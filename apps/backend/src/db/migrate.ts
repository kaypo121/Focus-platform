import { loadConfig } from '../config/env';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { resolve } from 'node:path';

/**
 * Applies pending SQL migrations. Migrations are generated with drizzle-kit
 * and committed to the repository so deployments are reproducible.
 */
async function main(): Promise<void> {
  // loadConfig() also loads .env files and validates the base environment.
  loadConfig();
  const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  if (!migrationUrl) {
    throw new Error(
      'MIGRATION_DATABASE_URL is required for migrations (use the owning/admin role, not the application role).',
    );
  }
  const client = postgres(migrationUrl, { max: 1, prepare: false });
  try {
    const db = drizzle(client);
    const folder = resolve(__dirname, '../../drizzle');
    console.log(`Applying migrations from ${folder}`);
    await migrate(db, { migrationsFolder: folder });
    console.log('Migrations applied.');
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('Migration failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
