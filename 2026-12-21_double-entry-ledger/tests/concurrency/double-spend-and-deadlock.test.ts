import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/index.js';
import { runMigrations } from '../../src/shared/db/index.js';

async function resetDb(ctx: AppContext): Promise<void> {
  await ctx.pool.query('ALTER TABLE ledger.journal_entries DISABLE TRIGGER trg_journal_entries_immutable');
  await ctx.pool.query('ALTER TABLE ledger.journal_transactions DISABLE TRIGGER trg_journal_transactions_immutable');
  await ctx.pool.query('ALTER TABLE audit.audit_logs DISABLE TRIGGER trg_audit_logs_immutable');

  await ctx.pool.query(`
    TRUNCATE TABLE
      ledger.outbox_events,
      ledger.journal_entries,
      ledger.journal_transactions,
      accounts.statement_entries,
      accounts.processed_events,
      transfers.transfers,
      transfers.idempotency_keys,
      fx_rates.fx_quotes,
      audit.audit_logs,
      audit.processed_events
    RESTART IDENTITY CASCADE
  `);

  await ctx.pool.query(`DELETE FROM accounts.balance_projections WHERE account_id IN (SELECT id FROM accounts.accounts WHERE is_system = FALSE)`);
  await ctx.pool.query(`DELETE FROM accounts.accounts WHERE is_system = FALSE`);
  await ctx.pool.query(`UPDATE accounts.balance_projections SET balance_minor = 0, version = 0`);
  await ctx.pool.query(`
    DELETE FROM ledger.account_locks
    WHERE account_id NOT IN (
      '00000000-0000-4000-8000-000000000101',
      '00000000-0000-4000-8000-000000000102',
      '00000000-0000-4000-8000-000000000103',
      '00000000-0000-4000-8000-000000000104',
      '00000000-0000-4000-8000-000000000201',
      '00000000-0000-4000-8000-000000000202',
      '00000000-0000-4000-8000-000000000203',
      '00000000-0000-4000-8000-000000000204',
      '00000000-0000-4000-8000-000000000301',
      '00000000-0000-4000-8000-000000000302',
      '00000000-0000-4000-8000-000000000303',
      '00000000-0000-4000-8000-000000000304'
    )
  `);

  await ctx.pool.query('ALTER TABLE ledger.journal_entries ENABLE TRIGGER trg_journal_entries_immutable');
  await ctx.pool.query('ALTER TABLE ledger.journal_transactions ENABLE TRIGGER trg_journal_transactions_immutable');
  await ctx.pool.query('ALTER TABLE audit.audit_logs ENABLE TRIGGER trg_audit_logs_immutable');

  await ctx.redis.flushdb();
}

describe('Concurrency Torture Tests (Law 8)', () => {
  let ctx: AppContext;

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    ctx = await buildApp(config);
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    await runMigrations(ctx.pool, path.resolve(currentDir, '../../migrations'));
  });

  beforeEach(async () => {
    await resetDb(ctx);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('prevents double-spending under 50 concurrent withdrawals against a $100 wallet', async () => {
    // Create & fund wallet with $100.00 (10000 minor units)
    const wallet = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'torture-user', name: 'Torture USD', currency: 'USD' },
      })
    ).json();

    await ctx.app.inject({
      method: 'POST',
      url: '/v1/wallets/fund',
      headers: { 'idempotency-key': randomUUID() },
      payload: { account_id: wallet.id, currency: 'USD', amount_minor: '10000' },
    });

    // Fire 50 concurrent $10.00 (1000 minor) withdrawals simultaneously
    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, idx) =>
        ctx.app.inject({
          method: 'POST',
          url: '/v1/wallets/withdraw',
          headers: { 'idempotency-key': `withdraw-race-${idx}-${randomUUID()}` },
          payload: {
            account_id: wallet.id,
            currency: 'USD',
            amount_minor: '1000',
            description: `Concurrent withdraw #${idx}`,
          },
        }),
      ),
    );

    const succeeded = responses.filter((r) => r.statusCode === 201);
    const rejectedInsufficient = responses.filter((r) => r.statusCode === 422);
    const serverErrors = responses.filter((r) => r.statusCode >= 500);

    expect(serverErrors).toHaveLength(0);
    expect(succeeded).toHaveLength(10);
    expect(rejectedInsufficient).toHaveLength(40);

    // Drain all outbox events
    while ((await ctx.outboxWorker.drainOnce()) > 0) {
      // keep draining
    }

    const bal = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${wallet.id}/balance` })
    ).json();
    expect(bal.balance_minor).toBe('0');

    const recon = (
      await ctx.app.inject({ method: 'GET', url: '/v1/audit/reconciliation' })
    ).json();
    expect(recon.trial_balance_ok).toBe(true);
    expect(recon.mismatches).toEqual([]);
    expect(recon.projections_match_ledger).toBe(true);
    expect(recon.audit_hash_chain_valid).toBe(true);
    expect(recon.status).toBe('OK');
  });

  it('prevents deadlocks under 50 concurrent bidirectional A<->B transfers via deterministic UUID lock ordering', async () => {
    const walletA = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'user-a', name: 'Wallet A', currency: 'USD' },
      })
    ).json();

    const walletB = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'user-b', name: 'Wallet B', currency: 'USD' },
      })
    ).json();

    await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: '/v1/wallets/fund',
        headers: { 'idempotency-key': randomUUID() },
        payload: { account_id: walletA.id, currency: 'USD', amount_minor: '50000' },
      }),
      ctx.app.inject({
        method: 'POST',
        url: '/v1/wallets/fund',
        headers: { 'idempotency-key': randomUUID() },
        payload: { account_id: walletB.id, currency: 'USD', amount_minor: '50000' },
      }),
    ]);

    // 25 A->B and 25 B->A interleaved simultaneously
    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => {
        const aToB = idx % 2 === 0;
        return ctx.app.inject({
          method: 'POST',
          url: '/v1/transfers',
          headers: { 'idempotency-key': `deadlock-race-${idx}-${randomUUID()}` },
          payload: {
            source_account_id: aToB ? walletA.id : walletB.id,
            destination_account_id: aToB ? walletB.id : walletA.id,
            currency: 'USD',
            amount_minor: '1000',
            description: `Bidirectional #${idx}`,
          },
        });
      }),
    );

    const succeeded = responses.filter((r) => r.statusCode === 201);
    expect(succeeded).toHaveLength(50);

    while ((await ctx.outboxWorker.drainOnce()) > 0) {
      // keep draining
    }

    const balA = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${walletA.id}/balance` })
    ).json();
    const balB = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${walletB.id}/balance` })
    ).json();

    expect(balA.balance_minor).toBe('50000');
    expect(balB.balance_minor).toBe('50000');

    const recon = (
      await ctx.app.inject({ method: 'GET', url: '/v1/audit/reconciliation' })
    ).json();
    expect(recon.trial_balance_ok).toBe(true);
    expect(recon.mismatches).toEqual([]);
    expect(recon.projections_match_ledger).toBe(true);
    expect(recon.audit_hash_chain_valid).toBe(true);
    expect(recon.status).toBe('OK');
  });
});
