import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuditService } from '../application/audit-service.js';
import type { ReconciliationService } from '../application/reconciliation-service.js';

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function registerAuditRoutes(
  app: FastifyInstance,
  auditService: AuditService,
  reconciliationService: ReconciliationService,
): void {
  app.get(
    '/v1/audit/logs',
    {
      schema: {
        tags: ['Audit'],
        summary: 'Query immutable SHA-256 hash-chained audit trail',
      },
    },
    async (request, reply) => {
      const { limit, offset } = auditQuerySchema.parse(request.query);
      const [logs, chain] = await Promise.all([
        auditService.listLogs(limit, offset),
        auditService.verifyChain(),
      ]);

      return reply.status(200).send({
        chain_valid: chain.valid,
        checked_count: chain.checkedCount,
        broken_at_sequence: chain.brokenAtSequence,
        logs: logs.map((l) => ({
          sequence_no: l.sequenceNo.toString(),
          id: l.id,
          event_id: l.eventId,
          event_type: l.eventType,
          aggregate_id: l.aggregateId,
          payload: l.payload,
          prev_hash: l.prevHash,
          entry_hash: l.entryHash,
          created_at: l.createdAt,
        })),
      });
    },
  );

  app.get(
    '/v1/audit/reconciliation',
    {
      schema: {
        tags: ['Audit'],
        summary:
          'Run full ledger reconciliation: trial balance zero-sum, CQRS projections vs ledger entries, and audit hash chain',
      },
    },
    async (_request, reply) => {
      const report = await reconciliationService.runFullReconciliation();
      return reply.status(200).send({
        status: report.status,
        trial_balance_ok: report.trialBalanceOk,
        projections_match_ledger: report.projectionsMatchLedger,
        audit_hash_chain_valid: report.auditHashChainValid,
        checked_accounts: report.checkedAccounts,
        checked_audit_entries: report.checkedAuditEntries,
        mismatches: report.mismatches,
        trial_balance: report.trialBalance,
      });
    },
  );
}
