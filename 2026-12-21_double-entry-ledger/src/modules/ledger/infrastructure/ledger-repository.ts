import type { DbClient, DbPool } from '../../../shared/db/index.js';
import type { LedgerTransactionPostedEvent } from '../../../shared/event-bus/index.js';
import type { AccountType, Currency, EntryDirection } from '../../../shared/types/index.js';
import type {
  CurrencyTrialBalance,
  JournalEntryRecord,
  JournalTransactionRecord,
} from '../domain/journal.js';

export interface LedgerAccountLockRow {
  readonly accountId: string;
  readonly currency: Currency;
  readonly accountType: AccountType;
  readonly allowNegative: boolean;
}

export interface DerivedAccountBalance {
  readonly accountId: string;
  readonly currency: Currency;
  readonly accountType: AccountType;
  readonly balanceMinor: bigint;
}

export interface OutboxEventRow {
  readonly id: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payload: LedgerTransactionPostedEvent;
}

export class LedgerRepository {
  constructor(private readonly pool: DbPool) {}

  public async registerAccountLock(params: {
    accountId: string;
    currency: Currency;
    accountType: AccountType;
    allowNegative: boolean;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO ledger.account_locks (account_id, currency, account_type, allow_negative)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id) DO NOTHING`,
      [params.accountId, params.currency, params.accountType, params.allowNegative],
    );
  }

  /**
   * Law 8: Lock participating account_locks rows in deterministic ascending UUID order
   * to guarantee deadlock freedom under concurrent transfers.
   */
  public async lockAccountsDeterministic(
    client: DbClient,
    accountIds: ReadonlyArray<string>,
  ): Promise<Map<string, LedgerAccountLockRow>> {
    const uniqueSorted = [...new Set(accountIds)].sort((a, b) => a.localeCompare(b));
    const result = await client.query<{
      account_id: string;
      currency: Currency;
      account_type: AccountType;
      allow_negative: boolean;
    }>(
      `SELECT account_id, currency, account_type, allow_negative
       FROM ledger.account_locks
       WHERE account_id = ANY($1::uuid[])
       ORDER BY account_id ASC
       FOR UPDATE`,
      [uniqueSorted],
    );

    const map = new Map<string, LedgerAccountLockRow>();
    for (const row of result.rows) {
      map.set(row.account_id, {
        accountId: row.account_id,
        currency: row.currency,
        accountType: row.account_type,
        allowNegative: row.allow_negative,
      });
    }
    return map;
  }

  /**
   * Law 1: Derive true balance strictly from append-only ledger.journal_entries.
   */
  public async computeAccountBalances(
    client: DbClient,
    accountIds: ReadonlyArray<string>,
  ): Promise<Map<string, { debits: bigint; credits: bigint }>> {
    const uniqueIds = [...new Set(accountIds)];
    const result = await client.query<{
      account_id: string;
      total_debits: string;
      total_credits: string;
    }>(
      `SELECT
         account_id,
         COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END), 0)::text AS total_debits,
         COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END), 0)::text AS total_credits
       FROM ledger.journal_entries
       WHERE account_id = ANY($1::uuid[])
       GROUP BY account_id`,
      [uniqueIds],
    );

    const map = new Map<string, { debits: bigint; credits: bigint }>();
    for (const id of uniqueIds) {
      map.set(id, { debits: 0n, credits: 0n });
    }
    for (const row of result.rows) {
      map.set(row.account_id, {
        debits: BigInt(row.total_debits),
        credits: BigInt(row.total_credits),
      });
    }
    return map;
  }

  public async insertTransaction(
    client: DbClient,
    params: {
      id: string;
      referenceId: string;
      description: string;
      fxQuoteId: string | null;
      metadata: Record<string, unknown>;
    },
  ): Promise<string> {
    const result = await client.query<{ created_at: Date }>(
      `INSERT INTO ledger.journal_transactions (id, reference_id, description, fx_quote_id, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING created_at`,
      [
        params.id,
        params.referenceId,
        params.description,
        params.fxQuoteId,
        JSON.stringify(params.metadata),
      ],
    );
    return result.rows[0]!.created_at.toISOString();
  }

  public async insertEntry(
    client: DbClient,
    params: {
      id: string;
      transactionId: string;
      accountId: string;
      currency: Currency;
      direction: EntryDirection;
      amountMinor: bigint;
    },
  ): Promise<string> {
    const result = await client.query<{ created_at: Date }>(
      `INSERT INTO ledger.journal_entries (id, transaction_id, account_id, currency, direction, amount_minor)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING created_at`,
      [
        params.id,
        params.transactionId,
        params.accountId,
        params.currency,
        params.direction,
        params.amountMinor.toString(),
      ],
    );
    return result.rows[0]!.created_at.toISOString();
  }

  public async insertOutboxEvent(
    client: DbClient,
    params: {
      id: string;
      aggregateId: string;
      eventType: string;
      payload: LedgerTransactionPostedEvent;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO ledger.outbox_events (id, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [params.id, params.aggregateId, params.eventType, JSON.stringify(params.payload)],
    );
  }

  public async getTransactionById(transactionId: string): Promise<JournalTransactionRecord | null> {
    const txRes = await this.pool.query<{
      id: string;
      reference_id: string;
      description: string;
      fx_quote_id: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id, reference_id, description, fx_quote_id, metadata, created_at
       FROM ledger.journal_transactions
       WHERE id = $1`,
      [transactionId],
    );

    const txRow = txRes.rows[0];
    if (!txRow) {
      return null;
    }

    const entriesRes = await this.pool.query<{
      id: string;
      transaction_id: string;
      account_id: string;
      currency: Currency;
      direction: EntryDirection;
      amount_minor: string;
      created_at: Date;
    }>(
      `SELECT id, transaction_id, account_id, currency, direction, amount_minor::text, created_at
       FROM ledger.journal_entries
       WHERE transaction_id = $1
       ORDER BY created_at ASC, id ASC`,
      [transactionId],
    );

    const entries: JournalEntryRecord[] = entriesRes.rows.map((r) => ({
      id: r.id,
      transactionId: r.transaction_id,
      accountId: r.account_id,
      currency: r.currency,
      direction: r.direction,
      amountMinor: BigInt(r.amount_minor),
      createdAt: r.created_at.toISOString(),
    }));

    return {
      id: txRow.id,
      referenceId: txRow.reference_id,
      description: txRow.description,
      fxQuoteId: txRow.fx_quote_id,
      metadata: txRow.metadata,
      createdAt: txRow.created_at.toISOString(),
      entries,
    };
  }

  public async getTrialBalance(): Promise<CurrencyTrialBalance[]> {
    const result = await this.pool.query<{
      currency: Currency;
      total_debits: string;
      total_credits: string;
    }>(
      `SELECT
         currency,
         COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END), 0)::text AS total_debits,
         COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END), 0)::text AS total_credits
       FROM ledger.journal_entries
       GROUP BY currency
       ORDER BY currency ASC`,
    );

    return result.rows.map((r) => {
      const totalDebitsMinor = BigInt(r.total_debits);
      const totalCreditsMinor = BigInt(r.total_credits);
      return {
        currency: r.currency,
        totalDebitsMinor,
        totalCreditsMinor,
        isBalanced: totalDebitsMinor === totalCreditsMinor,
      };
    });
  }

  public async getAllDerivedBalances(): Promise<DerivedAccountBalance[]> {
    const result = await this.pool.query<{
      account_id: string;
      currency: Currency;
      account_type: AccountType;
      total_debits: string;
      total_credits: string;
    }>(
      `SELECT
         al.account_id,
         al.currency,
         al.account_type,
         COALESCE(SUM(CASE WHEN je.direction = 'DEBIT' THEN je.amount_minor ELSE 0 END), 0)::text AS total_debits,
         COALESCE(SUM(CASE WHEN je.direction = 'CREDIT' THEN je.amount_minor ELSE 0 END), 0)::text AS total_credits
       FROM ledger.account_locks al
       LEFT JOIN ledger.journal_entries je ON je.account_id = al.account_id
       GROUP BY al.account_id, al.currency, al.account_type
       ORDER BY al.account_id ASC`,
    );

    return result.rows.map((r) => {
      const debits = BigInt(r.total_debits);
      const credits = BigInt(r.total_credits);
      const isDebitNormal = r.account_type === 'ASSET' || r.account_type === 'EXPENSE';
      const balanceMinor = isDebitNormal ? debits - credits : credits - debits;
      return {
        accountId: r.account_id,
        currency: r.currency,
        accountType: r.account_type,
        balanceMinor,
      };
    });
  }

  public async claimUnpublishedOutboxBatch(
    client: DbClient,
    batchSize: number,
  ): Promise<OutboxEventRow[]> {
    const result = await client.query<{
      id: string;
      aggregate_id: string;
      event_type: string;
      payload: LedgerTransactionPostedEvent;
    }>(
      `SELECT id, aggregate_id, event_type, payload
       FROM ledger.outbox_events
       WHERE published_at IS NULL
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );

    return result.rows.map((r) => ({
      id: r.id,
      aggregateId: r.aggregate_id,
      eventType: r.event_type,
      payload: r.payload,
    }));
  }

  public async markOutboxEventPublished(client: DbClient, eventId: string): Promise<void> {
    await client.query(
      `UPDATE ledger.outbox_events
       SET published_at = NOW()
       WHERE id = $1`,
      [eventId],
    );
  }
}
