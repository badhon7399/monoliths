import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadConfig } from './shared/config/index.js';
import { runMigrations } from './shared/db/index.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const ctx = await buildApp(config);

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(currentDir, '../migrations');
  await runMigrations(ctx.pool, migrationsDir);

  ctx.outboxWorker.start();

  await ctx.app.listen({
    host: config.HOST,
    port: config.PORT,
  });

  const shutdown = async (signal: string): Promise<void> => {
    ctx.app.log.info({ signal }, 'Graceful shutdown initiated');
    try {
      await ctx.close();
      process.exit(0);
    } catch (err) {
      ctx.app.log.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void main().catch((err: unknown) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
