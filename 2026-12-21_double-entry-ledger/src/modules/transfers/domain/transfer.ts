import { canonicalJsonStringify, sha256Hex, type Currency } from '../../../shared/types/index.js';

export type TransferType = 'FUND' | 'WITHDRAW' | 'P2P' | 'FX';
export type TransferStatus = 'PENDING' | 'COMPLETED' | 'FAILED';
export type IdempotencyStatus = 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export interface TransferEntity {
  readonly id: string;
  readonly type: TransferType;
  readonly status: TransferStatus;
  readonly sourceAccountId: string | null;
  readonly destinationAccountId: string | null;
  readonly sourceCurrency: Currency;
  readonly sourceAmountMinor: bigint;
  readonly targetCurrency: Currency;
  readonly targetAmountMinor: bigint;
  readonly feeMinor: bigint;
  readonly fxQuoteId: string | null;
  readonly journalTransactionId: string | null;
  readonly idempotencyKey: string;
  readonly failureReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IdempotencyRecord {
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly status: IdempotencyStatus;
  readonly httpStatus: number | null;
  readonly responseBody: unknown;
}

/**
 * Law 9: request_hash = SHA256(method + path + canonical_json_body)
 */
export function computeRequestHash(method: string, path: string, body: unknown): string {
  const canonical = canonicalJsonStringify(body ?? {});
  return sha256Hex(`${method.toUpperCase()}:${path}:${canonical}`);
}
