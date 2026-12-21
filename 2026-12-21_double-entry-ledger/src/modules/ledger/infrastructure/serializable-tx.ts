import type { DbClient, DbPool } from '../../../shared/db/index.js';

const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

function isRetryablePgError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && RETRYABLE_PG_CODES.has(code);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface SerializableTxOptions {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly advisoryLockKeys?: ReadonlyArray<string>;
}

/**
 * Law 8: Execute ledger mutations inside PostgreSQL SERIALIZABLE transactions
 * with bounded exponential backoff + jitter on SQLSTATE 40001 (serialization_failure)
 * or 40P01 (deadlock_detected).
 *
 * When advisoryLockKeys are provided, deterministic ascending session-level
 * advisory locks are acquired BEFORE starting the SERIALIZABLE snapshot so
 * high-contention contenders on the same accounts serialize cleanly without
 * stale-snapshot SSI aborts, while still preserving SERIALIZABLE + FOR UPDATE.
 */
export async function runSerializableTransaction<T>(
  pool: DbPool,
  fn: (client: DbClient) => Promise<T>,
  options: SerializableTxOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 15;
  const sortedLockKeys = [...new Set(options.advisoryLockKeys ?? [])].sort((a, b) =>
    a.localeCompare(b),
  );

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const client = await pool.connect();
    let locksAcquired = false;
    try {
      for (const key of sortedLockKeys) {
        await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
      }
      locksAcquired = sortedLockKeys.length > 0;

      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback errors if connection already aborted
      }

      if (isRetryablePgError(err) && attempt < maxRetries) {
        const expDelay = baseDelayMs * Math.pow(2, attempt);
        const jitter = Math.floor(Math.random() * baseDelayMs);
        await sleep(expDelay + jitter);
        continue;
      }

      throw err;
    } finally {
      if (locksAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock_all()');
        } catch {
          // Ignore unlock errors on broken connection
        }
      }
      client.release();
    }
  }

  throw new Error('Exhausted serializable transaction retries');
}
