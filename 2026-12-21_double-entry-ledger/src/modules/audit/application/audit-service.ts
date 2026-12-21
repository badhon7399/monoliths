import { randomUUID } from 'node:crypto';
import type { DbPool } from '../../../shared/db/index.js';
import type { LedgerTransactionPostedEvent } from '../../../shared/event-bus/index.js';
import {
  computeAuditEntryHash,
  verifyHashChain,
  type AuditLogRecord,
  type HashChainVerificationResult,
} from '../domain/hash-chain.js';
import { AuditRepository } from '../infrastructure/audit-repository.js';

/**
 * Law 10: Idempotent Audit consumer guarded by audit.processed_events,
 * writing immutable SHA-256 hash-chained records into audit.audit_logs.
 */
export class AuditService {
  private readonly repo: AuditRepository;

  constructor(private readonly pool: DbPool) {
    this.repo = new AuditRepository(pool);
  }

  public async handleLedgerTransactionPosted(event: LedgerTransactionPostedEvent): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.repo.acquireChainLock(client);

      const claimed = await this.repo.tryRecordProcessedEvent(
        client,
        event.eventId,
        event.eventType,
      );
      if (!claimed) {
        await client.query('COMMIT');
        return;
      }

      const prevHash = await this.repo.getLatestHash(client);
      const payload: Record<string, unknown> = {
        transactionId: event.transactionId,
        referenceId: event.referenceId,
        description: event.description,
        fxQuoteId: event.fxQuoteId,
        occurredAt: event.occurredAt,
        entries: event.entries,
      };

      const entryHash = computeAuditEntryHash({
        prevHash,
        eventId: event.eventId,
        eventType: event.eventType,
        aggregateId: event.transactionId,
        payload,
      });

      await this.repo.insertAuditLog(client, {
        id: randomUUID(),
        eventId: event.eventId,
        eventType: event.eventType,
        aggregateId: event.transactionId,
        payload,
        prevHash,
        entryHash,
      });

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async listLogs(limit: number, offset: number): Promise<AuditLogRecord[]> {
    return this.repo.listAuditLogs(limit, offset);
  }

  public async verifyChain(): Promise<HashChainVerificationResult> {
    const records = await this.repo.getAllAuditLogsOrdered();
    return verifyHashChain(records);
  }
}
