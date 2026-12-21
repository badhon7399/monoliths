import { canonicalJsonStringify, sha256Hex } from '../../../shared/types/index.js';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditLogRecord {
  readonly sequenceNo: bigint;
  readonly id: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly aggregateId: string;
  readonly payload: Record<string, unknown>;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly createdAt: string;
}

export interface HashChainVerificationResult {
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly brokenAtSequence: string | null;
}

export function computeAuditEntryHash(params: {
  prevHash: string;
  eventId: string;
  eventType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}): string {
  const canonicalPayload = canonicalJsonStringify(params.payload);
  return sha256Hex(
    `${params.prevHash}|${params.eventId}|${params.eventType}|${params.aggregateId}|${canonicalPayload}`,
  );
}

export function verifyHashChain(
  records: ReadonlyArray<AuditLogRecord>,
): HashChainVerificationResult {
  let expectedPrevHash = GENESIS_HASH;

  for (const record of records) {
    if (record.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        checkedCount: records.length,
        brokenAtSequence: record.sequenceNo.toString(),
      };
    }

    const recomputed = computeAuditEntryHash({
      prevHash: record.prevHash,
      eventId: record.eventId,
      eventType: record.eventType,
      aggregateId: record.aggregateId,
      payload: record.payload,
    });

    if (recomputed !== record.entryHash) {
      return {
        valid: false,
        checkedCount: records.length,
        brokenAtSequence: record.sequenceNo.toString(),
      };
    }

    expectedPrevHash = record.entryHash;
  }

  return {
    valid: true,
    checkedCount: records.length,
    brokenAtSequence: null,
  };
}
