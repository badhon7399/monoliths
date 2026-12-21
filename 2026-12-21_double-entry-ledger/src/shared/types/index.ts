import { createHash } from 'node:crypto';
import { ValidationError } from '../errors/index.js';

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'BDT'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ENTRY_DIRECTIONS = ['DEBIT', 'CREDIT'] as const;
export type EntryDirection = (typeof ENTRY_DIRECTIONS)[number];

export function isSupportedCurrency(value: string): value is Currency {
  return (SUPPORTED_CURRENCIES as ReadonlyArray<string>).includes(value);
}

/**
 * Normal-balance signed delta for double-entry accounting:
 * - ASSET / EXPENSE: DEBIT increases (+), CREDIT decreases (-)
 * - LIABILITY / EQUITY / REVENUE: CREDIT increases (+), DEBIT decreases (-)
 */
export function computeSignedDelta(
  accountType: AccountType,
  direction: EntryDirection,
  amountMinor: bigint,
): bigint {
  const isDebitNormal = accountType === 'ASSET' || accountType === 'EXPENSE';
  if (isDebitNormal) {
    return direction === 'DEBIT' ? amountMinor : -amountMinor;
  }
  return direction === 'CREDIT' ? amountMinor : -amountMinor;
}

/**
 * Deterministic system account UUIDs seeded in 006_seed_system_accounts.sql
 */
export const SYSTEM_ACCOUNTS: Readonly<
  Record<
    Currency,
    {
      readonly treasury: string;
      readonly feeRevenue: string;
      readonly fxClearing: string;
    }
  >
> = {
  USD: {
    treasury: '00000000-0000-4000-8000-000000000101',
    feeRevenue: '00000000-0000-4000-8000-000000000201',
    fxClearing: '00000000-0000-4000-8000-000000000301',
  },
  EUR: {
    treasury: '00000000-0000-4000-8000-000000000102',
    feeRevenue: '00000000-0000-4000-8000-000000000202',
    fxClearing: '00000000-0000-4000-8000-000000000302',
  },
  GBP: {
    treasury: '00000000-0000-4000-8000-000000000103',
    feeRevenue: '00000000-0000-4000-8000-000000000203',
    fxClearing: '00000000-0000-4000-8000-000000000303',
  },
  BDT: {
    treasury: '00000000-0000-4000-8000-000000000104',
    feeRevenue: '00000000-0000-4000-8000-000000000204',
    fxClearing: '00000000-0000-4000-8000-000000000304',
  },
};

const STRICT_INT_REGEX = /^\d+$/;

/**
 * Parses a positive minor-unit amount from integer string or safe integer number.
 * Rejects floating-point numbers and non-positive values (Law 4).
 */
export function parsePositiveMinorUnits(input: string | number, fieldName = 'amount_minor'): bigint {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input <= 0) {
      throw new ValidationError(
        `${fieldName} must be a positive integer in minor units (no decimals)`,
      );
    }
    return BigInt(input);
  }
  if (!STRICT_INT_REGEX.test(input)) {
    throw new ValidationError(
      `${fieldName} must be a base-10 positive integer string in minor units`,
    );
  }
  const value = BigInt(input);
  if (value <= 0n) {
    throw new ValidationError(`${fieldName} must be greater than zero`);
  }
  return value;
}

export function parseNonNegativeMinorUnits(
  input: string | number,
  fieldName = 'fee_minor',
): bigint {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input < 0) {
      throw new ValidationError(
        `${fieldName} must be a non-negative integer in minor units (no decimals)`,
      );
    }
    return BigInt(input);
  }
  if (!STRICT_INT_REGEX.test(input)) {
    throw new ValidationError(
      `${fieldName} must be a base-10 non-negative integer string in minor units`,
    );
  }
  return BigInt(input);
}

/**
 * Canonical JSON serialization with recursively sorted object keys for deterministic hashing.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries = keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`);
  return `{${entries.join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export interface IdempotentExecutionResult<T> {
  readonly statusCode: number;
  readonly body: T;
  readonly replayed: boolean;
}

export interface IdempotencyRunner {
  execute<T>(params: {
    idempotencyKey: string | undefined;
    method: string;
    path: string;
    body: unknown;
    operation: () => Promise<{ statusCode: number; body: T }>;
  }): Promise<IdempotentExecutionResult<T>>;
}

