import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://ledger:ledger_secret@localhost:5432/ledger_db'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(10).default(100),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  FX_QUOTE_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().min(60).default(86400),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
