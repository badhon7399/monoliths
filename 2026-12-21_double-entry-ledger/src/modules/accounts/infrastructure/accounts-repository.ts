import type { DbClient, DbPool } from '../../../shared/db/index.js';
import type { AccountType, Currency, EntryDirection } from '../../../shared/types/index.js';
import type {
  AccountEntity,
  AccountStatus,
  BalanceProjection,
  StatementEntry,
} from '../domain/account.js';

export class AccountsRepository {
  constructor(private readonly pool: DbPool) {}

  public async createAccountWithProjection(params: {
    id: string;
    ownerId: string;
    name: string;
    accountType: AccountType;
    currency: Currency;
    isSystem: boolean;
    allowNegative: boolean;
  }): Promise<AccountEntity> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{
        id: string;
        owner_id: string;
        name: string;
        account_type: AccountType;
        currency: Currency;
        is_system: boolean;
        allow_negative: boolean;
        status: AccountStatus;
        created_at: Date;
      }>(
        `INSERT INTO accounts.accounts (id, owner_id, name, account_type, currency, is_system, allow_negative, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')
         RETURNING id, owner_id, name, account_type, currency, is_system, allow_negative, status, created_at`,
        [
          params.id,
          params.ownerId,
          params.name,
          params.accountType,
          params.currency,
          params.isSystem,
          params.allowNegative,
        ],
      );

      await client.query(
        `INSERT INTO accounts.balance_projections (account_id, currency, balance_minor, version)
         VALUES ($1, $2, 0, 0)`,
        [params.id, params.currency],
      );

      await client.query('COMMIT');
      const row = res.rows[0]!;
      return {
        id: row.id,
        ownerId: row.owner_id,
        name: row.name,
        accountType: row.account_type,
        currency: row.currency,
        isSystem: row.is_system,
        allowNegative: row.allow_negative,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getAccountById(accountId: string): Promise<AccountEntity | null> {
    const res = await this.pool.query<{
      id: string;
      owner_id: string;
      name: string;
      account_type: AccountType;
      currency: Currency;
      is_system: boolean;
      allow_negative: boolean;
      status: AccountStatus;
      created_at: Date;
    }>(
      `SELECT id, owner_id, name, account_type, currency, is_system, allow_negative, status, created_at
       FROM accounts.accounts
       WHERE id = $1`,
      [accountId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      ownerId: row.owner_id,
      name: row.name,
      accountType: row.account_type,
      currency: row.currency,
      isSystem: row.is_system,
      allowNegative: row.allow_negative,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    };
  }

  public async getProjectedBalance(accountId: string): Promise<BalanceProjection | null> {
    const res = await this.pool.query<{
      account_id: string;
      currency: Currency;
      balance_minor: string;
      version: string;
      updated_at: Date;
    }>(
      `SELECT account_id, currency, balance_minor::text, version::text, updated_at
       FROM accounts.balance_projections
       WHERE account_id = $1`,
      [accountId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      accountId: row.account_id,
      currency: row.currency,
      balanceMinor: BigInt(row.balance_minor),
      version: BigInt(row.version),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  public async getAllProjectedBalances(): Promise<BalanceProjection[]> {
    const res = await this.pool.query<{
      account_id: string;
      currency: Currency;
      balance_minor: string;
      version: string;
      updated_at: Date;
    }>(
      `SELECT account_id, currency, balance_minor::text, version::text, updated_at
       FROM accounts.balance_projections
       ORDER BY account_id ASC`,
    );

    return res.rows.map((row) => ({
      accountId: row.account_id,
      currency: row.currency,
      balanceMinor: BigInt(row.balance_minor),
      version: BigInt(row.version),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  public async getStatement(
    accountId: string,
    limit: number,
    offset: number,
  ): Promise<StatementEntry[]> {
    const res = await this.pool.query<{
      entry_id: string;
      account_id: string;
      transaction_id: string;
      currency: Currency;
      direction: EntryDirection;
      amount_minor: string;
      signed_delta_minor: string;
      description: string;
      reference_id: string;
      occurred_at: Date;
    }>(
      `SELECT entry_id, account_id, transaction_id, currency, direction,
              amount_minor::text, signed_delta_minor::text, description, reference_id, occurred_at
       FROM accounts.statement_entries
       WHERE account_id = $1
       ORDER BY occurred_at DESC, entry_id DESC
       LIMIT $2 OFFSET $3`,
      [accountId, limit, offset],
    );

    return res.rows.map((row) => ({
      entryId: row.entry_id,
      accountId: row.account_id,
      transactionId: row.transaction_id,
      currency: row.currency,
      direction: row.direction,
      amountMinor: BigInt(row.amount_minor),
      signedDeltaMinor: BigInt(row.signed_delta_minor),
      description: row.description,
      referenceId: row.reference_id,
      occurredAt: row.occurred_at.toISOString(),
    }));
  }

  /**
   * Inbox deduplication check inside a transaction.
   * Returns true if the event was newly claimed, false if already processed.
   */
  public async tryRecordProcessedEvent(
    client: DbClient,
    eventId: string,
    eventType: string,
  ): Promise<boolean> {
    const res = await client.query<{ event_id: string }>(
      `INSERT INTO accounts.processed_events (event_id, event_type)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, eventType],
    );
    return res.rowCount === 1;
  }

  public async applyBalanceDelta(
    client: DbClient,
    accountId: string,
    deltaMinor: bigint,
  ): Promise<void> {
    await client.query(
      `UPDATE accounts.balance_projections
       SET balance_minor = balance_minor + $2,
           version = version + 1,
           updated_at = NOW()
       WHERE account_id = $1`,
      [accountId, deltaMinor.toString()],
    );
  }

  public async insertStatementEntry(
    client: DbClient,
    entry: StatementEntry,
  ): Promise<void> {
    await client.query(
      `INSERT INTO accounts.statement_entries (
         entry_id, account_id, transaction_id, currency, direction,
         amount_minor, signed_delta_minor, description, reference_id, occurred_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (entry_id) DO NOTHING`,
      [
        entry.entryId,
        entry.accountId,
        entry.transactionId,
        entry.currency,
        entry.direction,
        entry.amountMinor.toString(),
        entry.signedDeltaMinor.toString(),
        entry.description,
        entry.referenceId,
        entry.occurredAt,
      ],
    );
  }
}
