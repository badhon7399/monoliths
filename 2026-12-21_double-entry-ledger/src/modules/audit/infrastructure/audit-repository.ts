import type { DbClient, DbPool } from '../../../shared/db/index.js';
import { GENESIS_HASH, type AuditLogRecord } from '../domain/hash-chain.js';

const AUDIT_CHAIN_ADVISORY_LOCK_KEY = 987654321;

export class AuditRepository {
  constructor(private readonly pool: DbPool) {}

  public async acquireChainLock(client: DbClient): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_CHAIN_ADVISORY_LOCK_KEY]);
  }

  public async tryRecordProcessedEvent(
    client: DbClient,
    eventId: string,
    eventType: string,
  ): Promise<boolean> {
    const res = await client.query<{ event_id: string }>(
      `INSERT INTO audit.processed_events (event_id, event_type)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, eventType],
    );
    return res.rowCount === 1;
  }

  public async getLatestHash(client: DbClient): Promise<string> {
    const res = await client.query<{ entry_hash: string }>(
      `SELECT entry_hash
       FROM audit.audit_logs
       ORDER BY sequence_no DESC
       LIMIT 1`,
    );
    return res.rows[0]?.entry_hash ?? GENESIS_HASH;
  }

  public async insertAuditLog(
    client: DbClient,
    params: {
      id: string;
      eventId: string;
      eventType: string;
      aggregateId: string;
      payload: Record<string, unknown>;
      prevHash: string;
      entryHash: string;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit.audit_logs (
         id, event_id, event_type, aggregate_id, payload, prev_hash, entry_hash
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        params.id,
        params.eventId,
        params.eventType,
        params.aggregateId,
        JSON.stringify(params.payload),
        params.prevHash,
        params.entryHash,
      ],
    );
  }

  public async listAuditLogs(limit: number, offset: number): Promise<AuditLogRecord[]> {
    const res = await this.pool.query<{
      sequence_no: string;
      id: string;
      event_id: string;
      event_type: string;
      aggregate_id: string;
      payload: Record<string, unknown>;
      prev_hash: string;
      entry_hash: string;
      created_at: Date;
    }>(
      `SELECT al.sequence_no::text AS sequence_no, al.id, al.event_id, al.event_type, al.aggregate_id, al.payload, al.prev_hash, al.entry_hash, al.created_at
       FROM audit.audit_logs al
       ORDER BY al.sequence_no ASC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );

    return res.rows.map((r) => ({
      sequenceNo: BigInt(r.sequence_no),
      id: r.id,
      eventId: r.event_id,
      eventType: r.event_type,
      aggregateId: r.aggregate_id,
      payload: r.payload,
      prevHash: r.prev_hash,
      entryHash: r.entry_hash,
      createdAt: r.created_at.toISOString(),
    }));
  }

  public async getAllAuditLogsOrdered(): Promise<AuditLogRecord[]> {
    const res = await this.pool.query<{
      sequence_no: string;
      id: string;
      event_id: string;
      event_type: string;
      aggregate_id: string;
      payload: Record<string, unknown>;
      prev_hash: string;
      entry_hash: string;
      created_at: Date;
    }>(
      `SELECT al.sequence_no::text AS sequence_no, al.id, al.event_id, al.event_type, al.aggregate_id, al.payload, al.prev_hash, al.entry_hash, al.created_at
       FROM audit.audit_logs al
       ORDER BY al.sequence_no ASC`,
    );

    return res.rows.map((r) => ({
      sequenceNo: BigInt(r.sequence_no),
      id: r.id,
      eventId: r.event_id,
      eventType: r.event_type,
      aggregateId: r.aggregate_id,
      payload: r.payload,
      prevHash: r.prev_hash,
      entryHash: r.entry_hash,
      createdAt: r.created_at.toISOString(),
    }));
  }
}
