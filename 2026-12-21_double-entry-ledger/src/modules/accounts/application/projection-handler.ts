import type { DbPool } from '../../../shared/db/index.js';
import type { LedgerTransactionPostedEvent } from '../../../shared/event-bus/index.js';
import { computeSignedDelta } from '../../../shared/types/index.js';
import { AccountsRepository } from '../infrastructure/accounts-repository.js';

/**
 * Law 10: Idempotent CQRS projection consumer guarded by accounts.processed_events Inbox table.
 */
export class AccountsProjectionHandler {
  private readonly repo: AccountsRepository;

  constructor(private readonly pool: DbPool) {
    this.repo = new AccountsRepository(pool);
  }

  public async handleLedgerTransactionPosted(event: LedgerTransactionPostedEvent): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const claimed = await this.repo.tryRecordProcessedEvent(
        client,
        event.eventId,
        event.eventType,
      );
      if (!claimed) {
        await client.query('COMMIT');
        return;
      }

      for (const entry of event.entries) {
        const amountMinor = BigInt(entry.amountMinor);
        const signedDeltaMinor = computeSignedDelta(
          entry.accountType,
          entry.direction,
          amountMinor,
        );

        await this.repo.applyBalanceDelta(client, entry.accountId, signedDeltaMinor);
        await this.repo.insertStatementEntry(client, {
          entryId: entry.entryId,
          accountId: entry.accountId,
          transactionId: event.transactionId,
          currency: entry.currency,
          direction: entry.direction,
          amountMinor,
          signedDeltaMinor,
          description: event.description,
          referenceId: event.referenceId,
          occurredAt: event.occurredAt,
        });
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
