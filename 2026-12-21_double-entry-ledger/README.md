# Double-Entry Digital Ledger & Multi-Currency Wallet (Modular Monolith)

A production-grade **Modular Monolith** implementing an immutable, double-entry digital ledger and multi-currency wallet system in **TypeScript 5 / Node.js 22**, **Fastify**, **PostgreSQL 16**, and **Redis 7**.

## Architectural Highlights (The 10 Engineering Laws)

1. **No Mutable Balance Column in the Write Model:** Source-of-truth balances are derived strictly from append-only `ledger.journal_entries`. Fast reads are served asynchronously from the CQRS read model (`accounts.balance_projections`).
2. **Append-Only Immutable Ledger:** PostgreSQL `BEFORE UPDATE OR DELETE` triggers on `ledger.journal_transactions`, `ledger.journal_entries`, and `audit.audit_logs` unconditionally reject mutations.
3. **Strict Double-Entry Zero-Sum Invariant (Code + DB):** Every journal transaction has `>= 2` entries and `SUM(DEBIT) = SUM(CREDIT)` per currency, enforced in both the domain layer and a PostgreSQL `DEFERRABLE INITIALLY DEFERRED` constraint trigger.
4. **Integer Minor Units Only:** Zero floating-point arithmetic anywhere. Monetary amounts use `BIGINT` / JS `bigint` minor units; FX rates use `1e8` scaled integers with deterministic half-even (banker's) rounding.
5. **Multi-Currency FX via System Clearing Accounts:** Cross-currency transfers execute inside ONE atomic journal transaction with two balanced currency legs routed through `SYSTEM_FX_CLEARING_<CCY>`.
6. **Schema-per-Module Data Isolation:** Five isolated PostgreSQL schemas (`accounts`, `ledger`, `transfers`, `fx_rates`, `audit`) with zero cross-schema foreign keys and zero cross-schema SQL `JOIN`s.
7. **Automated Modular Monolith Boundaries:** Enforced in CI via `dependency-cruiser` (`.dependency-cruiser.cjs`) — modules may only communicate through another module's public `index.ts` barrel file or `src/shared/`.
8. **Concurrency, Overdraft Protection & Deadlock Prevention:** Ledger writes run in PostgreSQL `SERIALIZABLE` transactions with bounded exponential retry on `40001`/`40P01` and deterministic ascending UUID account locking.
9. **End-to-End Idempotency (`Idempotency-Key`):** Every mutating `POST` endpoint enforces SHA-256 canonical request hashing, Redis fast-path short-circuiting, atomic Postgres claiming, `X-Idempotent-Replayed: true` replays, `422` payload mismatch rejection, and `409` in-flight conflict handling.
10. **Transactional Outbox + Inbox + CQRS Projections + SHA-256 Audit Chain:** `LedgerTransactionPosted` events are written in the same DB transaction as the journal entries, relayed via `FOR UPDATE SKIP LOCKED`, and consumed idempotently by `accounts` (CQRS balance + statement projections) and `audit` (tamper-evident SHA-256 hash chain).

## Quick Start

```bash
# 1. Start PostgreSQL 16 and Redis 7
make infra

# 2. Install dependencies and run SQL migrations
npm install
make migrate

# 3. Verify strict types, architectural boundaries, and all tests
make typecheck
make lint-arch
make test

# 4. Run the server (OpenAPI 3.1 docs at http://localhost:3000/docs)
make dev
```

Or run the entire stack in Docker:

```bash
make up
```

## API Endpoints

| Method | Path | Idempotency-Key | Description |
|---|---|---|---|
| `GET` | `/health` | No | Liveness/readiness check (PostgreSQL + Redis) |
| `GET` | `/docs` | No | OpenAPI 3.1 Swagger UI |
| `POST` | `/v1/accounts` | **Required** | Create a multi-currency wallet (`USD`, `EUR`, `GBP`, `BDT`) |
| `GET` | `/v1/accounts/:id/balance` | No | Read CQRS projected balance |
| `GET` | `/v1/accounts/:id/statement` | No | Read paginated account statement |
| `POST` | `/v1/wallets/fund` | **Required** | Fund wallet from `SYSTEM_TREASURY_<CCY>` |
| `POST` | `/v1/wallets/withdraw` | **Required** | Withdraw wallet to `SYSTEM_TREASURY_<CCY>` (overdraft-checked) |
| `POST` | `/v1/transfers` | **Required** | Same-currency P2P transfer with optional fee |
| `GET` | `/v1/fx/rates` | No | List `1e8`-scaled exchange rates |
| `POST` | `/v1/fx/quotes` | No | Create a 60s TTL locked FX quote (Redis + Postgres) |
| `POST` | `/v1/transfers/fx` | **Required** | Atomic cross-currency FX transfer via system clearing accounts |
| `GET` | `/v1/ledger/transactions/:id` | No | Inspect immutable journal transaction and entries |
| `GET` | `/v1/ledger/trial-balance` | No | Per-currency trial balance directly from `ledger.journal_entries` |
| `GET` | `/v1/audit/logs` | No | Query SHA-256 hash-chained audit trail |
| `GET` | `/v1/audit/reconciliation` | No | Full reconciliation (trial balance, projections vs ledger, hash chain) |

## Load Benchmarking (`k6`)

```bash
make bench
```
