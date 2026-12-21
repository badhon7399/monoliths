import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ACCOUNT_TYPES,
  SUPPORTED_CURRENCIES,
  type IdempotencyRunner,
} from '../../../shared/types/index.js';
import type { AccountsService } from '../application/accounts-service.js';

const createAccountBodySchema = z.object({
  owner_id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  currency: z.enum(SUPPORTED_CURRENCIES),
  account_type: z.enum(ACCOUNT_TYPES).optional(),
});

const accountParamsSchema = z.object({
  id: z.string().uuid(),
});

const statementQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export function registerAccountsRoutes(
  app: FastifyInstance,
  accountsService: AccountsService,
  idempotency: IdempotencyRunner,
): void {
  app.post(
    '/v1/accounts',
    {
      schema: {
        tags: ['Accounts'],
        summary: 'Create a new multi-currency wallet account (requires Idempotency-Key)',
        headers: {
          type: 'object',
          properties: {
            'idempotency-key': { type: 'string' },
          },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['owner_id', 'name', 'currency'],
          properties: {
            owner_id: { type: 'string' },
            name: { type: 'string' },
            currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            account_type: { type: 'string', enum: [...ACCOUNT_TYPES] },
          },
        },
      },
    },
    async (request, reply) => {
      const idempotencyKey = request.headers['idempotency-key'];
      const key = typeof idempotencyKey === 'string' ? idempotencyKey : undefined;

      const parsedBody = createAccountBodySchema.parse(request.body);

      const result = await idempotency.execute({
        idempotencyKey: key,
        method: request.method,
        path: '/v1/accounts',
        body: parsedBody,
        operation: async () => {
          const account = await accountsService.createWallet({
            ownerId: parsedBody.owner_id,
            name: parsedBody.name,
            currency: parsedBody.currency,
            accountType: parsedBody.account_type,
          });

          return {
            statusCode: 201,
            body: {
              id: account.id,
              owner_id: account.ownerId,
              name: account.name,
              account_type: account.accountType,
              currency: account.currency,
              status: account.status,
              created_at: account.createdAt,
            },
          };
        },
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );

  app.get(
    '/v1/accounts/:id/balance',
    {
      schema: {
        tags: ['Accounts'],
        summary: 'Get CQRS projected balance for an account',
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const { id } = accountParamsSchema.parse(request.params);
      const projection = await accountsService.getProjectedBalance(id);
      return reply.status(200).send({
        account_id: projection.accountId,
        currency: projection.currency,
        balance_minor: projection.balanceMinor.toString(),
        version: projection.version.toString(),
        updated_at: projection.updatedAt,
      });
    },
  );

  app.get(
    '/v1/accounts/:id/statement',
    {
      schema: {
        tags: ['Accounts'],
        summary: 'Get paginated account statement from CQRS read model',
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const { id } = accountParamsSchema.parse(request.params);
      const { limit, offset } = statementQuerySchema.parse(request.query);
      const entries = await accountsService.getStatement(id, limit, offset);
      return reply.status(200).send({
        account_id: id,
        limit,
        offset,
        entries: entries.map((e) => ({
          entry_id: e.entryId,
          transaction_id: e.transactionId,
          currency: e.currency,
          direction: e.direction,
          amount_minor: e.amountMinor.toString(),
          signed_delta_minor: e.signedDeltaMinor.toString(),
          description: e.description,
          reference_id: e.referenceId,
          occurred_at: e.occurredAt,
        })),
      });
    },
  );
}
