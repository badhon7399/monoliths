import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  parseNonNegativeMinorUnits,
  parsePositiveMinorUnits,
  SUPPORTED_CURRENCIES,
  type IdempotencyRunner,
} from '../../../shared/types/index.js';
import type { TransfersService } from '../application/transfers-service.js';
import type { TransferEntity } from '../domain/transfer.js';

const walletFundingBodySchema = z.object({
  account_id: z.string().uuid(),
  currency: z.enum(SUPPORTED_CURRENCIES),
  amount_minor: z.union([z.string(), z.number()]),
  description: z.string().min(1).max(256).default('Wallet funding'),
});

const walletWithdrawBodySchema = z.object({
  account_id: z.string().uuid(),
  currency: z.enum(SUPPORTED_CURRENCIES),
  amount_minor: z.union([z.string(), z.number()]),
  description: z.string().min(1).max(256).default('Wallet withdrawal'),
});

const p2pTransferBodySchema = z.object({
  source_account_id: z.string().uuid(),
  destination_account_id: z.string().uuid(),
  currency: z.enum(SUPPORTED_CURRENCIES),
  amount_minor: z.union([z.string(), z.number()]),
  fee_minor: z.union([z.string(), z.number()]).optional(),
  description: z.string().min(1).max(256).default('P2P transfer'),
});

const fxTransferBodySchema = z.object({
  source_account_id: z.string().uuid(),
  destination_account_id: z.string().uuid(),
  fx_quote_id: z.string().uuid(),
  description: z.string().min(1).max(256).default('FX cross-currency transfer'),
});

function serializeTransfer(transfer: TransferEntity): Record<string, unknown> {
  return {
    id: transfer.id,
    type: transfer.type,
    status: transfer.status,
    source_account_id: transfer.sourceAccountId,
    destination_account_id: transfer.destinationAccountId,
    source_currency: transfer.sourceCurrency,
    source_amount_minor: transfer.sourceAmountMinor.toString(),
    target_currency: transfer.targetCurrency,
    target_amount_minor: transfer.targetAmountMinor.toString(),
    fee_minor: transfer.feeMinor.toString(),
    fx_quote_id: transfer.fxQuoteId,
    journal_transaction_id: transfer.journalTransactionId,
    idempotency_key: transfer.idempotencyKey,
    created_at: transfer.createdAt,
  };
}

export function registerTransfersRoutes(
  app: FastifyInstance,
  transfersService: TransfersService,
  idempotency: IdempotencyRunner,
): void {
  app.post(
    '/v1/wallets/fund',
    {
      schema: {
        tags: ['Transfers'],
        summary: 'Fund a user wallet from system treasury (requires Idempotency-Key)',
        headers: {
          type: 'object',
          properties: { 'idempotency-key': { type: 'string' } },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['account_id', 'currency', 'amount_minor'],
          properties: {
            account_id: { type: 'string', format: 'uuid' },
            currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            amount_minor: { type: 'string' },
            description: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const key =
        typeof request.headers['idempotency-key'] === 'string'
          ? request.headers['idempotency-key']
          : undefined;
      const parsed = walletFundingBodySchema.parse(request.body);
      const amountMinor = parsePositiveMinorUnits(parsed.amount_minor, 'amount_minor');

      const result = await idempotency.execute({
        idempotencyKey: key,
        method: request.method,
        path: '/v1/wallets/fund',
        body: parsed,
        operation: async () => {
          const transfer = await transfersService.fundWallet({
            accountId: parsed.account_id,
            currency: parsed.currency,
            amountMinor,
            description: parsed.description,
            idempotencyKey: key!,
          });
          return { statusCode: 201, body: serializeTransfer(transfer) };
        },
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );

  app.post(
    '/v1/wallets/withdraw',
    {
      schema: {
        tags: ['Transfers'],
        summary: 'Withdraw from a user wallet to system treasury (requires Idempotency-Key)',
        headers: {
          type: 'object',
          properties: { 'idempotency-key': { type: 'string' } },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['account_id', 'currency', 'amount_minor'],
          properties: {
            account_id: { type: 'string', format: 'uuid' },
            currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            amount_minor: { type: 'string' },
            description: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const key =
        typeof request.headers['idempotency-key'] === 'string'
          ? request.headers['idempotency-key']
          : undefined;
      const parsed = walletWithdrawBodySchema.parse(request.body);
      const amountMinor = parsePositiveMinorUnits(parsed.amount_minor, 'amount_minor');

      const result = await idempotency.execute({
        idempotencyKey: key,
        method: request.method,
        path: '/v1/wallets/withdraw',
        body: parsed,
        operation: async () => {
          const transfer = await transfersService.withdrawWallet({
            accountId: parsed.account_id,
            currency: parsed.currency,
            amountMinor,
            description: parsed.description,
            idempotencyKey: key!,
          });
          return { statusCode: 201, body: serializeTransfer(transfer) };
        },
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );

  app.post(
    '/v1/transfers',
    {
      schema: {
        tags: ['Transfers'],
        summary: 'Execute a same-currency P2P wallet transfer (requires Idempotency-Key)',
        headers: {
          type: 'object',
          properties: { 'idempotency-key': { type: 'string' } },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['source_account_id', 'destination_account_id', 'currency', 'amount_minor'],
          properties: {
            source_account_id: { type: 'string', format: 'uuid' },
            destination_account_id: { type: 'string', format: 'uuid' },
            currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            amount_minor: { type: 'string' },
            fee_minor: { type: 'string' },
            description: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const key =
        typeof request.headers['idempotency-key'] === 'string'
          ? request.headers['idempotency-key']
          : undefined;
      const parsed = p2pTransferBodySchema.parse(request.body);
      const amountMinor = parsePositiveMinorUnits(parsed.amount_minor, 'amount_minor');
      const feeMinor =
        parsed.fee_minor !== undefined
          ? parseNonNegativeMinorUnits(parsed.fee_minor, 'fee_minor')
          : 0n;

      const result = await idempotency.execute({
        idempotencyKey: key,
        method: request.method,
        path: '/v1/transfers',
        body: parsed,
        operation: async () => {
          const transfer = await transfersService.transferP2P({
            sourceAccountId: parsed.source_account_id,
            destinationAccountId: parsed.destination_account_id,
            currency: parsed.currency,
            amountMinor,
            feeMinor,
            description: parsed.description,
            idempotencyKey: key!,
          });
          return { statusCode: 201, body: serializeTransfer(transfer) };
        },
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );

  app.post(
    '/v1/transfers/fx',
    {
      schema: {
        tags: ['Transfers'],
        summary: 'Execute an atomic cross-currency FX transfer via System Clearing Accounts (requires Idempotency-Key)',
        headers: {
          type: 'object',
          properties: { 'idempotency-key': { type: 'string' } },
          required: ['idempotency-key'],
        },
        body: {
          type: 'object',
          required: ['source_account_id', 'destination_account_id', 'fx_quote_id'],
          properties: {
            source_account_id: { type: 'string', format: 'uuid' },
            destination_account_id: { type: 'string', format: 'uuid' },
            fx_quote_id: { type: 'string', format: 'uuid' },
            description: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const key =
        typeof request.headers['idempotency-key'] === 'string'
          ? request.headers['idempotency-key']
          : undefined;
      const parsed = fxTransferBodySchema.parse(request.body);

      const result = await idempotency.execute({
        idempotencyKey: key,
        method: request.method,
        path: '/v1/transfers/fx',
        body: parsed,
        operation: async () => {
          const transfer = await transfersService.transferFx({
            sourceAccountId: parsed.source_account_id,
            destinationAccountId: parsed.destination_account_id,
            fxQuoteId: parsed.fx_quote_id,
            description: parsed.description,
            idempotencyKey: key!,
          });
          return { statusCode: 201, body: serializeTransfer(transfer) };
        },
      });

      if (result.replayed) {
        reply.header('X-Idempotent-Replayed', 'true');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );
}
