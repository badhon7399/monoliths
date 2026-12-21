import { randomUUID } from 'node:crypto';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  AccountsProjectionHandler,
  AccountsService,
  registerAccountsRoutes,
} from './modules/accounts/index.js';
import {
  AuditService,
  ReconciliationService,
  registerAuditRoutes,
} from './modules/audit/index.js';
import { FxRatesService, registerFxRoutes } from './modules/fx-rates/index.js';
import {
  LedgerService,
  OutboxRelayWorker,
  registerLedgerRoutes,
} from './modules/ledger/index.js';
import {
  IdempotencyService,
  registerTransfersRoutes,
  TransfersRepository,
  TransfersService,
} from './modules/transfers/index.js';
import type { AppConfig } from './shared/config/index.js';
import { createDbPool, type DbPool } from './shared/db/index.js';
import { fastifyErrorHandler } from './shared/errors/index.js';
import { InProcessEventBus } from './shared/event-bus/index.js';
import { createLogger } from './shared/logger/index.js';
import { createRedisClient, type RedisClient } from './shared/redis/index.js';

export interface AppContext {
  readonly app: FastifyInstance;
  readonly pool: DbPool;
  readonly redis: RedisClient;
  readonly outboxWorker: OutboxRelayWorker;
  readonly eventBus: InProcessEventBus;
  readonly services: {
    readonly ledger: LedgerService;
    readonly accounts: AccountsService;
    readonly fxRates: FxRatesService;
    readonly transfers: TransfersService;
    readonly idempotency: IdempotencyService;
    readonly audit: AuditService;
    readonly reconciliation: ReconciliationService;
  };
  close(): Promise<void>;
}

export async function buildApp(config: AppConfig): Promise<AppContext> {
  const logger = createLogger(config.LOG_LEVEL);
  const pool = createDbPool(config.DATABASE_URL);
  const redis = createRedisClient(config.REDIS_URL);
  const eventBus = new InProcessEventBus();

  const app: FastifyInstance = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    genReqId: (req) => {
      const incoming = req.headers['x-correlation-id'];
      return typeof incoming === 'string' && incoming.trim().length > 0
        ? incoming.trim()
        : randomUUID();
    },
  });

  app.setErrorHandler(fastifyErrorHandler);

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Correlation-Id', String(request.id));
    return payload;
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Double-Entry Digital Ledger & Multi-Currency Wallet API',
        version: '1.0.0',
        description:
          'Modular Monolith implementing an immutable double-entry ledger, multi-currency FX clearing, CQRS projections, transactional outbox, and SHA-256 hash-chained audit logs.',
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  // Instantiate module services (strictly via public module contracts)
  const ledgerService = new LedgerService(pool);
  const accountsService = new AccountsService(pool, ledgerService);
  const accountsProjectionHandler = new AccountsProjectionHandler(pool);
  const fxRatesService = new FxRatesService(pool, redis, config.FX_QUOTE_TTL_SECONDS);
  const transfersRepo = new TransfersRepository(pool, redis);
  const idempotencyService = new IdempotencyService(
    transfersRepo,
    config.IDEMPOTENCY_TTL_SECONDS,
  );
  const transfersService = new TransfersService(
    transfersRepo,
    accountsService,
    ledgerService,
    fxRatesService,
  );
  const auditService = new AuditService(pool);
  const reconciliationService = new ReconciliationService(
    ledgerService,
    accountsService,
    auditService,
  );

  // Wire asynchronous CQRS & Audit consumers to the in-process Event Bus
  eventBus.subscribe('LedgerTransactionPosted', async (event) => {
    await accountsProjectionHandler.handleLedgerTransactionPosted(event);
  });
  eventBus.subscribe('LedgerTransactionPosted', async (event) => {
    await auditService.handleLedgerTransactionPosted(event);
  });

  const outboxWorker = new OutboxRelayWorker(
    pool,
    eventBus,
    logger,
    config.OUTBOX_POLL_INTERVAL_MS,
    config.OUTBOX_BATCH_SIZE,
  );

  // Healthcheck endpoint
  app.get(
    '/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Liveness and readiness check for PostgreSQL and Redis',
      },
    },
    async (_request, reply) => {
      await pool.query('SELECT 1');
      const pong = await redis.ping();
      return reply.status(200).send({
        status: 'ok',
        postgres: 'connected',
        redis: pong === 'PONG' ? 'connected' : pong,
      });
    },
  );

  // Register module HTTP routes
  registerAccountsRoutes(app, accountsService, idempotencyService);
  registerLedgerRoutes(app, ledgerService);
  registerFxRoutes(app, fxRatesService);
  registerTransfersRoutes(app, transfersService, idempotencyService);
  registerAuditRoutes(app, auditService, reconciliationService);

  return {
    app,
    pool,
    redis,
    outboxWorker,
    eventBus,
    services: {
      ledger: ledgerService,
      accounts: accountsService,
      fxRates: fxRatesService,
      transfers: transfersService,
      idempotency: idempotencyService,
      audit: auditService,
      reconciliation: reconciliationService,
    },
    async close(): Promise<void> {
      await outboxWorker.stop();
      await app.close();
      await redis.quit();
      await pool.end();
    },
  };
}
