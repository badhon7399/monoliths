import {
  ConflictError,
  UnprocessableEntityError,
  ValidationError,
} from '../../../shared/errors/index.js';
import type {
  IdempotencyRunner,
  IdempotentExecutionResult,
} from '../../../shared/types/index.js';
import { computeRequestHash } from '../domain/transfer.js';
import type { TransfersRepository } from '../infrastructure/transfers-repository.js';

/**
 * Law 9: End-to-End Idempotency Service backed by Redis (fast short-circuit)
 * and PostgreSQL transfers.idempotency_keys (durable atomic lock & response store).
 */
export class IdempotencyService implements IdempotencyRunner {
  constructor(
    private readonly repo: TransfersRepository,
    private readonly ttlSeconds: number = 86400,
  ) {}

  public async execute<T>(params: {
    idempotencyKey: string | undefined;
    method: string;
    path: string;
    body: unknown;
    operation: () => Promise<{ statusCode: number; body: T }>;
  }): Promise<IdempotentExecutionResult<T>> {
    const key = params.idempotencyKey?.trim();
    if (!key) {
      throw new ValidationError('Missing required Idempotency-Key HTTP header');
    }

    const requestHash = computeRequestHash(params.method, params.path, params.body);

    // 1. Fast-path Redis check
    const cached = await this.repo.getCachedIdempotency(key);
    if (cached) {
      if (cached.requestHash !== requestHash) {
        throw new UnprocessableEntityError(
          'Idempotency-Key was already used with a different request payload',
        );
      }
      return {
        statusCode: cached.httpStatus,
        body: cached.responseBody as T,
        replayed: true,
      };
    }

    // 2. Durable atomic claim in PostgreSQL
    const claimed = await this.repo.tryClaimIdempotencyKey(key, requestHash, this.ttlSeconds);
    if (!claimed) {
      const existing = await this.repo.getIdempotencyKey(key);
      if (!existing) {
        throw new ConflictError('Idempotency key currently processing');
      }
      if (existing.requestHash !== requestHash) {
        throw new UnprocessableEntityError(
          'Idempotency-Key was already used with a different request payload',
        );
      }
      if (existing.status === 'IN_PROGRESS') {
        throw new ConflictError('Idempotency key currently processing');
      }
      if (existing.status === 'COMPLETED' && existing.httpStatus !== null) {
        await this.repo.setCachedIdempotency(
          key,
          {
            requestHash: existing.requestHash,
            httpStatus: existing.httpStatus,
            responseBody: existing.responseBody,
          },
          this.ttlSeconds,
        );
        return {
          statusCode: existing.httpStatus,
          body: existing.responseBody as T,
          replayed: true,
        };
      }
      throw new ConflictError('Idempotency key currently processing');
    }

    // 3. Execute mutating operation while holding IN_PROGRESS claim
    try {
      const result = await params.operation();
      await this.repo.completeIdempotencyKey(key, result.statusCode, result.body);
      await this.repo.setCachedIdempotency(
        key,
        {
          requestHash,
          httpStatus: result.statusCode,
          responseBody: result.body,
        },
        this.ttlSeconds,
      );
      return {
        statusCode: result.statusCode,
        body: result.body,
        replayed: false,
      };
    } catch (err) {
      // Release IN_PROGRESS lock on failure so callers can safely retry or fix input
      await this.repo.releaseIdempotencyKey(key);
      throw err;
    }
  }
}
