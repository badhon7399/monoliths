import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/index.js';
import { createDbPool, runMigrations } from './index.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createDbPool(config.DATABASE_URL);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(currentDir, '../../../migrations');

  try {
    const applied = await runMigrations(pool, migrationsDir);
    if (applied.length === 0) {
      console.log('Migrations already up to date.');
    } else {
      console.log(`Applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

void main().catch((err: unknown) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
