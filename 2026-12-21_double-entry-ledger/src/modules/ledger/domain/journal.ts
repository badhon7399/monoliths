import { LedgerInvariantError } from '../../../shared/errors/index.js';
import type { AccountType, Currency, EntryDirection } from '../../../shared/types/index.js';

export interface JournalEntryInput {
  readonly accountId: string;
  readonly currency: Currency;
  readonly direction: EntryDirection;
  readonly amountMinor: bigint;
}

export interface PostJournalTransactionInput {
  readonly referenceId: string;
  readonly description: string;
  readonly fxQuoteId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly entries: ReadonlyArray<JournalEntryInput>;
}

export interface JournalEntryRecord {
  readonly id: string;
  readonly transactionId: string;
  readonly accountId: string;
  readonly accountType?: AccountType;
  readonly currency: Currency;
  readonly direction: EntryDirection;
  readonly amountMinor: bigint;
  readonly createdAt: string;
}

export interface JournalTransactionRecord {
  readonly id: string;
  readonly referenceId: string;
  readonly description: string;
  readonly fxQuoteId: string | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
  readonly entries: ReadonlyArray<JournalEntryRecord>;
}

export interface CurrencyTrialBalance {
  readonly currency: Currency;
  readonly totalDebitsMinor: bigint;
  readonly totalCreditsMinor: bigint;
  readonly isBalanced: boolean;
}

/**
 * Law 3: Domain-layer enforcement of double-entry zero-sum invariant.
 * Every transaction must have >= 2 entries, strictly positive integer amounts,
 * and SUM(DEBIT) === SUM(CREDIT) for every currency present.
 */
export function validateZeroSumEntries(entries: ReadonlyArray<JournalEntryInput>): void {
  if (entries.length < 2) {
    throw new LedgerInvariantError(
      `Double-entry transaction requires at least 2 entries (received ${entries.length})`,
    );
  }

  const perCurrency = new Map<Currency, { debits: bigint; credits: bigint }>();

  for (const entry of entries) {
    if (entry.amountMinor <= 0n) {
      throw new LedgerInvariantError(
        `Journal entry amount must be strictly positive (account ${entry.accountId})`,
      );
    }

    const totals = perCurrency.get(entry.currency) ?? { debits: 0n, credits: 0n };
    if (entry.direction === 'DEBIT') {
      totals.debits += entry.amountMinor;
    } else {
      totals.credits += entry.amountMinor;
    }
    perCurrency.set(entry.currency, totals);
  }

  for (const [currency, totals] of perCurrency.entries()) {
    if (totals.debits !== totals.credits) {
      throw new LedgerInvariantError(
        `Double-entry zero-sum violation for ${currency}: debits=${totals.debits.toString()} credits=${totals.credits.toString()}`,
      );
    }
  }
}
