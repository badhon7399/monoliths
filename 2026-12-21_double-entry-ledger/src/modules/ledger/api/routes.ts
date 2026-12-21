import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LedgerService } from '../application/ledger-service.js';

const txParamsSchema = z.object({
  id: z.string().uuid(),
});

export function registerLedgerRoutes(app: FastifyInstance, ledgerService: LedgerService): void {
  app.get(
    '/v1/ledger/transactions/:id',
    {
      schema: {
        tags: ['Ledger'],
        summary: 'Get immutable journal transaction and its double-entry lines',
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const { id } = txParamsSchema.parse(request.params);
      const tx = await ledgerService.getTransaction(id);
      return reply.status(200).send({
        id: tx.id,
        reference_id: tx.referenceId,
        description: tx.description,
        fx_quote_id: tx.fxQuoteId,
        metadata: tx.metadata,
        created_at: tx.createdAt,
        entries: tx.entries.map((e) => ({
          id: e.id,
          account_id: e.accountId,
          currency: e.currency,
          direction: e.direction,
          amount_minor: e.amountMinor.toString(),
          created_at: e.createdAt,
        })),
      });
    },
  );

  app.get(
    '/v1/ledger/trial-balance',
    {
      schema: {
        tags: ['Ledger'],
        summary: 'Compute per-currency trial balance directly from append-only journal entries',
      },
    },
    async (_request, reply) => {
      const balances = await ledgerService.getTrialBalance();
      return reply.status(200).send({
        all_balanced: balances.every((b) => b.isBalanced),
        currencies: balances.map((b) => ({
          currency: b.currency,
          total_debits_minor: b.totalDebitsMinor.toString(),
          total_credits_minor: b.totalCreditsMinor.toString(),
          is_balanced: b.isBalanced,
        })),
      });
    },
  );
}
