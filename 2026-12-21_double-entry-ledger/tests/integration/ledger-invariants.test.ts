import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/shared/config/index.js';
import { runMigrations } from '../../src/shared/db/index.js';
import { SYSTEM_ACCOUNTS } from '../../src/shared/types/index.js';

async function resetTestDatabase(ctx: AppContext): Promise<void> {
  // Temporarily disable immutability triggers ONLY inside test reset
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

describe('Integration Tests: All 10 Engineering Laws', () => {
  let ctx: AppContext;

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    ctx = await buildApp(config);
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    await runMigrations(ctx.pool, path.resolve(currentDir, '../../migrations'));
  });

  beforeEach(async () => {
    await resetTestDatabase(ctx);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('serves /health and OpenAPI 3.1 /docs/json', async () => {
    const health = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      status: 'ok',
      postgres: 'connected',
      redis: 'connected',
    });

    const docs = await ctx.app.inject({ method: 'GET', url: '/docs/json' });
    expect(docs.statusCode).toBe(200);
    expect(docs.json().openapi).toBe('3.1.0');
  });

  it('Law 2 & Law 3: DB triggers enforce immutability and deferred zero-sum invariant even on raw SQL', async () => {
    // 1. Create an account via API
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      headers: { 'idempotency-key': `acct-${randomUUID()}` },
      payload: { owner_id: 'user-1', name: 'USD Wallet', currency: 'USD' },
    });
    expect(createRes.statusCode).toBe(201);
    const accountId = createRes.json().id as string;

    // 2. Fund it so we have real ledger rows
    const fundRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/wallets/fund',
      headers: { 'idempotency-key': `fund-${randomUUID()}` },
      payload: { account_id: accountId, currency: 'USD', amount_minor: '5000' },
    });
    expect(fundRes.statusCode).toBe(201);
    const txId = fundRes.json().journal_transaction_id as string;

    // 3. Law 2: UPDATE and DELETE must raise 'Ledger tables are immutable'
    await expect(
      ctx.pool.query(`UPDATE ledger.journal_entries SET amount_minor = 99999 WHERE transaction_id = $1`, [txId]),
    ).rejects.toThrow(/Ledger tables are immutable/);

    await expect(
      ctx.pool.query(`DELETE FROM ledger.journal_transactions WHERE id = $1`, [txId]),
    ).rejects.toThrow(/Ledger tables are immutable/);

    // 4. Law 3: Direct raw SQL imbalanced insert must fail at COMMIT due to deferred constraint trigger
    const client = await ctx.pool.connect();
    try {
      const badTxId = randomUUID();
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO ledger.journal_transactions (id, reference_id, description) VALUES ($1, 'bad', 'imbalanced')`,
        [badTxId],
      );
      await client.query(
        `INSERT INTO ledger.journal_entries (id, transaction_id, account_id, currency, direction, amount_minor)
         VALUES ($1, $2, $3, 'USD', 'DEBIT', 1000), ($4, $2, $5, 'USD', 'CREDIT', 900)`,
        [randomUUID(), badTxId, SYSTEM_ACCOUNTS.USD.treasury, randomUUID(), accountId],
      );
      await expect(client.query('COMMIT')).rejects.toThrow(/Double-entry zero-sum violation/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });

  it('Law 4 & Law 9: Rejects floats and enforces full Idempotency-Key semantics (400, replay, 422, 409)', async () => {
    // Missing Idempotency-Key -> 400
    const missingHeader = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      payload: { owner_id: 'u1', name: 'W1', currency: 'USD' },
    });
    expect(missingHeader.statusCode).toBe(400);
    expect(missingHeader.headers['content-type']).toContain('application/problem+json');

    // Create account with idempotency key
    const idemKey = `create-${randomUUID()}`;
    const first = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      headers: { 'idempotency-key': idemKey },
      payload: { owner_id: 'u1', name: 'W1', currency: 'USD' },
    });
    expect(first.statusCode).toBe(201);
    expect(first.headers['x-idempotent-replayed']).toBeUndefined();

    // Replay same key + same payload -> identical response + X-Idempotent-Replayed: true
    const replay = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      headers: { 'idempotency-key': idemKey },
      payload: { owner_id: 'u1', name: 'W1', currency: 'USD' },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers['x-idempotent-replayed']).toBe('true');
    expect(replay.json().id).toBe(first.json().id);

    // Same key + DIFFERENT payload -> 422 Unprocessable Entity
    const mismatch = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      headers: { 'idempotency-key': idemKey },
      payload: { owner_id: 'u1', name: 'DIFFERENT', currency: 'USD' },
    });
    expect(mismatch.statusCode).toBe(422);

    // Floating-point monetary amount -> 400
    const floatRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/wallets/fund',
      headers: { 'idempotency-key': `float-${randomUUID()}` },
      payload: { account_id: first.json().id, currency: 'USD', amount_minor: 10.5 },
    });
    expect(floatRes.statusCode).toBe(400);

    // Simulate IN_PROGRESS key -> 409 Conflict
    const inflightKey = `inflight-${randomUUID()}`;
    const body = { owner_id: 'u2', name: 'W2', currency: 'EUR' };
    const { computeRequestHash } = await import('../../src/modules/transfers/index.js');
    await ctx.pool.query(
      `INSERT INTO transfers.idempotency_keys (idempotency_key, request_hash, status, expires_at)
       VALUES ($1, $2, 'IN_PROGRESS', NOW() + INTERVAL '1 hour')`,
      [inflightKey, computeRequestHash('POST', '/v1/accounts', body)],
    );
    const conflictRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/accounts',
      headers: { 'idempotency-key': inflightKey },
      payload: body,
    });
    expect(conflictRes.statusCode).toBe(409);
  });

  it('Law 5 & Law 10: P2P, Overdraft protection, Multi-Currency FX via Clearing Accounts, Outbox/Inbox, and Full Reconciliation', async () => {
    // Create Alice (USD), Bob (USD), Karim (BDT)
    const alice = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'alice', name: 'Alice USD', currency: 'USD' },
      })
    ).json();
    const bob = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'bob', name: 'Bob USD', currency: 'USD' },
      })
    ).json();
    const karim = (
      await ctx.app.inject({
        method: 'POST',
        url: '/v1/accounts',
        headers: { 'idempotency-key': randomUUID() },
        payload: { owner_id: 'karim', name: 'Karim BDT', currency: 'BDT' },
      })
    ).json();

    // Fund Alice $100.00 (10000 minor)
    const fund = await ctx.app.inject({
      method: 'POST',
      url: '/v1/wallets/fund',
      headers: { 'idempotency-key': randomUUID() },
      payload: { account_id: alice.id, currency: 'USD', amount_minor: '10000' },
    });
    expect(fund.statusCode).toBe(201);

    // P2P transfer $25.00 + $1.00 fee from Alice to Bob
    const p2p = await ctx.app.inject({
      method: 'POST',
      url: '/v1/transfers',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        source_account_id: alice.id,
        destination_account_id: bob.id,
        currency: 'USD',
        amount_minor: '2500',
        fee_minor: '100',
      },
    });
    expect(p2p.statusCode).toBe(201);

    // Overdraft attempt: Alice only has 7400 USD left; try withdrawing 7500 -> 422
    const overdraft = await ctx.app.inject({
      method: 'POST',
      url: '/v1/wallets/withdraw',
      headers: { 'idempotency-key': randomUUID() },
      payload: { account_id: alice.id, currency: 'USD', amount_minor: '7500' },
    });
    expect(overdraft.statusCode).toBe(422);

    // FX Quote: $50.00 USD -> BDT (1 USD = 120 BDT => 600000 minor BDT)
    const quoteRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/fx/quotes',
      payload: { base_currency: 'USD', quote_currency: 'BDT', source_amount_minor: '5000' },
    });
    expect(quoteRes.statusCode).toBe(201);
    const quote = quoteRes.json();
    expect(quote.target_amount_minor).toBe('600000');

    // Execute FX transfer
    const fxRes = await ctx.app.inject({
      method: 'POST',
      url: '/v1/transfers/fx',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        source_account_id: alice.id,
        destination_account_id: karim.id,
        fx_quote_id: quote.id,
      },
    });
    expect(fxRes.statusCode).toBe(201);
    const fxTxId = fxRes.json().journal_transaction_id as string;

    // Verify 4 balanced entries (2 USD + 2 BDT) in ONE atomic journal transaction
    const ledgerTxRes = await ctx.app.inject({
      method: 'GET',
      url: `/v1/ledger/transactions/${fxTxId}`,
    });
    expect(ledgerTxRes.statusCode).toBe(200);
    const ledgerTx = ledgerTxRes.json();
    expect(ledgerTx.fx_quote_id).toBe(quote.id);
    expect(ledgerTx.entries).toHaveLength(4);

    // Reusing consumed quote must fail with 409 Conflict
    const reuseQuote = await ctx.app.inject({
      method: 'POST',
      url: '/v1/transfers/fx',
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        source_account_id: alice.id,
        destination_account_id: karim.id,
        fx_quote_id: quote.id,
      },
    });
    expect(reuseQuote.statusCode).toBe(409);

    // Drain Outbox Relay Worker to trigger CQRS projections & Audit hash chain
    const drained = await ctx.outboxWorker.drainOnce();
    expect(drained).toBe(3);

    // Verify CQRS projected balances
    const aliceBal = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${alice.id}/balance` })
    ).json();
    const bobBal = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${bob.id}/balance` })
    ).json();
    const karimBal = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${karim.id}/balance` })
    ).json();

    expect(aliceBal.balance_minor).toBe('2400'); // 10000 - 2600 - 5000
    expect(bobBal.balance_minor).toBe('2500');
    expect(karimBal.balance_minor).toBe('600000');

    // Verify statement read model
    const stmt = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${alice.id}/statement` })
    ).json();
    expect(stmt.entries).toHaveLength(3);

    // Verify Inbox idempotency: re-publishing an already processed event must NOT double-apply!
    const outboxRow = await ctx.pool.query<{ payload: unknown }>(
      'SELECT payload FROM ledger.outbox_events LIMIT 1',
    );
    await ctx.eventBus.publish(
      'LedgerTransactionPosted',
      outboxRow.rows[0]!.payload as never,
    );
    const aliceBalAfterDup = (
      await ctx.app.inject({ method: 'GET', url: `/v1/accounts/${alice.id}/balance` })
    ).json();
    expect(aliceBalAfterDup.balance_minor).toBe('2400');

    // Full reconciliation check
    const reconRes = await ctx.app.inject({ method: 'GET', url: '/v1/audit/reconciliation' });
    expect(reconRes.statusCode).toBe(200);
    const recon = reconRes.json();
    expect(recon.status).toBe('OK');
    expect(recon.trial_balance_ok).toBe(true);
    expect(recon.projections_match_ledger).toBe(true);
    expect(recon.audit_hash_chain_valid).toBe(true);
    expect(recon.mismatches).toEqual([]);
    expect(recon.checked_audit_entries).toBe(3);
  });
});
