import { randomUUID } from 'node:crypto';
import type { DbPool } from '../../../shared/db/index.js';
import {
  InsufficientFundsError,
  LedgerInvariantError,
  NotFoundError,
} from '../../../shared/errors/index.js';
import type {
  LedgerEntryEventItem,
  LedgerTransactionPostedEvent,
} from '../../../shared/event-bus/index.js';
import {
  computeSignedDelta,
  type AccountType,
  type Currency,
} from '../../../shared/types/index.js';
import {
  validateZeroSumEntries,
  type CurrencyTrialBalance,
  type JournalEntryRecord,
  type JournalTransactionRecord,
  type PostJournalTransactionInput,
} from '../domain/journal.js';
import {
  LedgerRepository,
  type DerivedAccountBalance,
} from '../infrastructure/ledger-repository.js';
import { runSerializableTransaction } from '../infrastructure/serializable-tx.js';

export class LedgerService {
  private readonly repo: LedgerRepository;

  constructor(private readonly pool: DbPool) {
    this.repo = new LedgerRepository(pool);
  }

  public async registerAccount(params: {
    accountId: string;
    currency: Currency;
    accountType: AccountType;
    allowNegative: boolean;
  }): Promise<void> {
    await this.repo.registerAccountLock(params);
  }

  /**
   * Atomically posts a balanced double-entry journal transaction inside a
   * PostgreSQL SERIALIZABLE transaction with deterministic account locking,
   * overdraft verification, and Transactional Outbox event emission.
   */
  public async postJournalTransaction(
    input: PostJournalTransactionInput,
  ): Promise<JournalTransactionRecord> {
    validateZeroSumEntries(input.entries);

    const participatingAccountIds = input.entries.map((e) => e.accountId);

    return runSerializableTransaction(
      this.pool,
      async (client) => {
      // 1. Lock all participating accounts in deterministic ascending UUID order
      const locks = await this.repo.lockAccountsDeterministic(client, participatingAccountIds);

      for (const entry of input.entries) {
        const lock = locks.get(entry.accountId);
        if (!lock) {
          throw new NotFoundError(`Ledger account ${entry.accountId} not found`);
        }
        if (lock.currency !== entry.currency) {
          throw new LedgerInvariantError(
            `Currency mismatch for account ${entry.accountId}: account is ${lock.currency}, entry is ${entry.currency}`,
          );
        }
      }

      // 2. Derive current balances strictly from append-only journal_entries
      const currentTotals = await this.repo.computeAccountBalances(
        client,
        participatingAccountIds,
      );

      // Accumulate net deltas per account to handle multiple entries for the same account in one tx
      const pendingDeltas = new Map<string, bigint>();
      for (const entry of input.entries) {
        const lock = locks.get(entry.accountId)!;
        const delta = computeSignedDelta(lock.accountType, entry.direction, entry.amountMinor);
        pendingDeltas.set(entry.accountId, (pendingDeltas.get(entry.accountId) ?? 0n) + delta);
      }

      // 3. Overdraft check for accounts that disallow negative balances
      for (const [accountId, netDelta] of pendingDeltas.entries()) {
        const lock = locks.get(accountId)!;
        if (lock.allowNegative) {
          continue;
        }
        const totals = currentTotals.get(accountId) ?? { debits: 0n, credits: 0n };
        const isDebitNormal = lock.accountType === 'ASSET' || lock.accountType === 'EXPENSE';
        const currentBalance = isDebitNormal
          ? totals.debits - totals.credits
          : totals.credits - totals.debits;

        if (currentBalance + netDelta < 0n) {
          throw new InsufficientFundsError(accountId, lock.currency);
        }
      }

      // 4. Append journal transaction & journal entries
      const txId = randomUUID();
      const txCreatedAt = await this.repo.insertTransaction(client, {
        id: txId,
        referenceId: input.referenceId,
        description: input.description,
        fxQuoteId: input.fxQuoteId ?? null,
        metadata: input.metadata ?? {},
      });

      const createdEntries: JournalEntryRecord[] = [];
      const eventEntries: LedgerEntryEventItem[] = [];

      for (const entry of input.entries) {
        const lock = locks.get(entry.accountId)!;
        const entryId = randomUUID();
        const entryCreatedAt = await this.repo.insertEntry(client, {
          id: entryId,
          transactionId: txId,
          accountId: entry.accountId,
          currency: entry.currency,
          direction: entry.direction,
          amountMinor: entry.amountMinor,
        });

        createdEntries.push({
          id: entryId,
          transactionId: txId,
          accountId: entry.accountId,
          accountType: lock.accountType,
          currency: entry.currency,
          direction: entry.direction,
          amountMinor: entry.amountMinor,
          createdAt: entryCreatedAt,
        });

        eventEntries.push({
          entryId,
          accountId: entry.accountId,
          accountType: lock.accountType,
          currency: entry.currency,
          direction: entry.direction,
          amountMinor: entry.amountMinor.toString(),
        });
      }

      // 5. Insert Transactional Outbox event in the exact same DB transaction
      const eventId = randomUUID();
      const eventPayload: LedgerTransactionPostedEvent = {
        eventId,
        eventType: 'LedgerTransactionPosted',
        occurredAt: txCreatedAt,
        transactionId: txId,
        referenceId: input.referenceId,
        description: input.description,
        fxQuoteId: input.fxQuoteId ?? null,
        entries: eventEntries,
      };

      await this.repo.insertOutboxEvent(client, {
        id: eventId,
        aggregateId: txId,
        eventType: 'LedgerTransactionPosted',
        payload: eventPayload,
      });

      return {
        id: txId,
        referenceId: input.referenceId,
        description: input.description,
        fxQuoteId: input.fxQuoteId ?? null,
        metadata: input.metadata ?? {},
        createdAt: txCreatedAt,
        entries: createdEntries,
      };
      },
      { advisoryLockKeys: participatingAccountIds },
    );
  }

  public async getTransaction(transactionId: string): Promise<JournalTransactionRecord> {
    const tx = await this.repo.getTransactionById(transactionId);
    if (!tx) {
      throw new NotFoundError(`Journal transaction ${transactionId} not found`);
    }
    return tx;
  }

  public async getTrialBalance(): Promise<CurrencyTrialBalance[]> {
    return this.repo.getTrialBalance();
  }

  public async getAllDerivedBalances(): Promise<DerivedAccountBalance[]> {
    return this.repo.getAllDerivedBalances();
  }
}
