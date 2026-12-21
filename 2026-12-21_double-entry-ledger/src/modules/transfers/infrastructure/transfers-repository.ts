import type { DbPool } from '../../../shared/db/index.js';
import type { RedisClient } from '../../../shared/redis/index.js';
import type { Currency } from '../../../shared/types/index.js';
import type {
  IdempotencyRecord,
  IdempotencyStatus,
  TransferEntity,
  TransferStatus,
  TransferType,
} from '../domain/transfer.js';

const IDEMPOTENCY_CACHE_PREFIX = 'idempotency:';

interface CachedIdempotencyJson {
  requestHash: string;
  httpStatus: number;
  responseBody: unknown;
}

export class TransfersRepository {
  constructor(
    private readonly pool: DbPool,
    private readonly redis: RedisClient,
  ) {}

  public async getCachedIdempotency(
    idempotencyKey: string,
  ): Promise<CachedIdempotencyJson | null> {
    const raw = await this.redis.get(`${IDEMPOTENCY_CACHE_PREFIX}${idempotencyKey}`);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as CachedIdempotencyJson;
  }

  public async setCachedIdempotency(
    idempotencyKey: string,
    payload: CachedIdempotencyJson,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.set(
      `${IDEMPOTENCY_CACHE_PREFIX}${idempotencyKey}`,
      JSON.stringify(payload),
      'EX',
      ttlSeconds,
    );
  }

  public async tryClaimIdempotencyKey(
    idempotencyKey: string,
    requestHash: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const res = await this.pool.query<{ idempotency_key: string }>(
      `INSERT INTO transfers.idempotency_keys (idempotency_key, request_hash, status, expires_at)
       VALUES ($1, $2, 'IN_PROGRESS', NOW() + ($3 || ' seconds')::interval)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [idempotencyKey, requestHash, ttlSeconds.toString()],
    );
    return res.rowCount === 1;
  }

  public async getIdempotencyKey(idempotencyKey: string): Promise<IdempotencyRecord | null> {
    const res = await this.pool.query<{
      idempotency_key: string;
      request_hash: string;
      status: IdempotencyStatus;
      http_status: number | null;
      response_body: unknown;
    }>(
      `SELECT idempotency_key, request_hash, status, http_status, response_body
       FROM transfers.idempotency_keys
       WHERE idempotency_key = $1`,
      [idempotencyKey],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      idempotencyKey: row.idempotency_key,
      requestHash: row.request_hash,
      status: row.status,
      httpStatus: row.http_status,
      responseBody: row.response_body,
    };
  }

  public async completeIdempotencyKey(
    idempotencyKey: string,
    httpStatus: number,
    responseBody: unknown,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE transfers.idempotency_keys
       SET status = 'COMPLETED',
           http_status = $2,
           response_body = $3::jsonb
       WHERE idempotency_key = $1`,
      [idempotencyKey, httpStatus, JSON.stringify(responseBody)],
    );
  }

  public async releaseIdempotencyKey(idempotencyKey: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM transfers.idempotency_keys
       WHERE idempotency_key = $1 AND status = 'IN_PROGRESS'`,
      [idempotencyKey],
    );
  }

  public async insertPendingTransfer(params: {
    id: string;
    type: TransferType;
    sourceAccountId: string | null;
    destinationAccountId: string | null;
    sourceCurrency: Currency;
    sourceAmountMinor: bigint;
    targetCurrency: Currency;
    targetAmountMinor: bigint;
    feeMinor: bigint;
    fxQuoteId: string | null;
    idempotencyKey: string;
  }): Promise<TransferEntity> {
    const res = await this.pool.query<{
      id: string;
      type: TransferType;
      status: TransferStatus;
      source_account_id: string | null;
      destination_account_id: string | null;
      source_currency: Currency;
      source_amount_minor: string;
      target_currency: Currency;
      target_amount_minor: string;
      fee_minor: string;
      fx_quote_id: string | null;
      journal_transaction_id: string | null;
      idempotency_key: string;
      failure_reason: string | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO transfers.transfers (
         id, type, status, source_account_id, destination_account_id,
         source_currency, source_amount_minor, target_currency, target_amount_minor,
         fee_minor, fx_quote_id, idempotency_key
       )
       VALUES ($1, $2, 'PENDING', $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, type, status, source_account_id, destination_account_id,
                 source_currency, source_amount_minor::text, target_currency,
                 target_amount_minor::text, fee_minor::text, fx_quote_id,
                 journal_transaction_id, idempotency_key, failure_reason,
                 created_at, updated_at`,
      [
        params.id,
        params.type,
        params.sourceAccountId,
        params.destinationAccountId,
        params.sourceCurrency,
        params.sourceAmountMinor.toString(),
        params.targetCurrency,
        params.targetAmountMinor.toString(),
        params.feeMinor.toString(),
        params.fxQuoteId,
        params.idempotencyKey,
      ],
    );

    const row = res.rows[0]!;
    return this.mapTransferRow(row);
  }

  public async markTransferCompleted(
    transferId: string,
    journalTransactionId: string,
  ): Promise<TransferEntity> {
    const res = await this.pool.query<{
      id: string;
      type: TransferType;
      status: TransferStatus;
      source_account_id: string | null;
      destination_account_id: string | null;
      source_currency: Currency;
      source_amount_minor: string;
      target_currency: Currency;
      target_amount_minor: string;
      fee_minor: string;
      fx_quote_id: string | null;
      journal_transaction_id: string | null;
      idempotency_key: string;
      failure_reason: string | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `UPDATE transfers.transfers
       SET status = 'COMPLETED',
           journal_transaction_id = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, type, status, source_account_id, destination_account_id,
                 source_currency, source_amount_minor::text, target_currency,
                 target_amount_minor::text, fee_minor::text, fx_quote_id,
                 journal_transaction_id, idempotency_key, failure_reason,
                 created_at, updated_at`,
      [transferId, journalTransactionId],
    );

    return this.mapTransferRow(res.rows[0]!);
  }

  public async markTransferFailed(transferId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE transfers.transfers
       SET status = 'FAILED',
           failure_reason = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [transferId, reason],
    );
  }

  private mapTransferRow(row: {
    id: string;
    type: TransferType;
    status: TransferStatus;
    source_account_id: string | null;
    destination_account_id: string | null;
    source_currency: Currency;
    source_amount_minor: string;
    target_currency: Currency;
    target_amount_minor: string;
    fee_minor: string;
    fx_quote_id: string | null;
    journal_transaction_id: string | null;
    idempotency_key: string;
    failure_reason: string | null;
    created_at: Date;
    updated_at: Date;
  }): TransferEntity {
    return {
      id: row.id,
      type: row.type,
      status: row.status,
      sourceAccountId: row.source_account_id,
      destinationAccountId: row.destination_account_id,
      sourceCurrency: row.source_currency,
      sourceAmountMinor: BigInt(row.source_amount_minor),
      targetCurrency: row.target_currency,
      targetAmountMinor: BigInt(row.target_amount_minor),
      feeMinor: BigInt(row.fee_minor),
      fxQuoteId: row.fx_quote_id,
      journalTransactionId: row.journal_transaction_id,
      idempotencyKey: row.idempotency_key,
      failureReason: row.failure_reason,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
