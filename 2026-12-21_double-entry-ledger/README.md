# Double-Entry Digital Ledger & Multi-Currency Wallet

> **Production-Grade Modular Monolith** implementing an immutable, double-entry financial ledger, multi-currency FX clearing engine, CQRS read projections, end-to-end idempotency, and a tamper-evident SHA-256 hash-chained audit trail.

![TypeScript 5](https://img.shields.io/badge/TypeScript-5.x_Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22_LTS-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5_OpenAPI_3.1-000000?style=for-the-badge&logo=fastify&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16_SERIALIZABLE-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Redis 7](https://img.shields.io/badge/Redis-7_Cache_%26_Idempotency-DC382D?style=for-the-badge&logo=redis&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Modular_Monolith-6366F1?style=for-the-badge)

<p align="center">
  <img src="./docs/images/hero-architecture.jpg" alt="Double-Entry Digital Ledger Modular Monolith Architecture" width="100%" />
</p>

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture & The 10 Engineering Laws](#2-system-architecture--the-10-engineering-laws)
3. [Data Model & Schema-per-Module Isolation](#3-data-model--schema-per-module-isolation)
4. [Double-Entry Accounting & Atomic Multi-Currency FX Clearing](#4-double-entry-accounting--atomic-multi-currency-fx-clearing)
5. [Concurrency, Overdraft & Deadlock Prevention](#5-concurrency-overdraft--deadlock-prevention)
6. [End-to-End Idempotency Design](#6-end-to-end-idempotency-design)
7. [Transactional Outbox, CQRS Projections & SHA-256 Audit Chain](#7-transactional-outbox-cqrs-projections--sha-256-audit-chain)
8. [Automated Architectural Governance (`dependency-cruiser`)](#8-automated-architectural-governance-dependency-cruiser)
9. [API Reference & Walkthrough (`curl`)](#9-api-reference--walkthrough-curl)
10. [Repository Layout](#10-repository-layout)
11. [Quick Start, Testing & Load Benchmarking](#11-quick-start-testing--load-benchmarking)

---

## 1. Executive Summary

Financial systems fail in subtle, catastrophic ways: floating-point rounding drift, race-condition double spends, deadlocks under hot-account contention, duplicate charges on network retries, and silent ledger mutations.

This project solves those failure modes inside a **strictly bounded Modular Monolith**:

- **Why a Modular Monolith?** You get single-process operational simplicity and ACID guarantees where they matter, while enforcing hard module contracts (`index.ts` barrels), zero cross-schema SQL `JOIN`s, and zero cross-schema foreign keys—meaning any module (`accounts`, `ledger`, `transfers`, `fx-rates`, `audit`) can be extracted into an independent microservice without rewriting its domain or persistence layer.
- **No ORM Magic:** Uses raw parameterized SQL (`pg`) with explicit `SERIALIZABLE` transaction boundaries, PostgreSQL `BEFORE UPDATE OR DELETE` immutability triggers, and `DEFERRABLE INITIALLY DEFERRED` zero-sum constraint triggers.

---

## 2. System Architecture & The 10 Engineering Laws

Every architectural decision in this codebase maps directly to 10 non-negotiable invariants enforced at both the application layer and the database/CI layer:

| # | Engineering Law | Enforcement Mechanism | Verification |
|---|---|---|---|
| **1** | **No Mutable Balance Column in Write Model** | Balances are derived strictly via `SUM` over append-only `ledger.journal_entries`. Fast reads come only from async CQRS `accounts.balance_projections`. | `002_ledger_schema.sql`, `reconciliation-service.ts` |
| **2** | **Append-Only Immutable Ledger** | PostgreSQL `BEFORE UPDATE OR DELETE` triggers unconditionally `RAISE EXCEPTION 'Ledger tables are immutable'` on `journal_transactions` & `journal_entries` (plus `audit.audit_logs`). | Integration test attempting raw SQL `UPDATE`/`DELETE` |
| **3** | **Strict Double-Entry Zero-Sum Invariant** | Validated in `validateZeroSumEntries()` **and** enforced by PostgreSQL `CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` per currency (`SUM(DEBIT) = SUM(CREDIT)`, `>= 2` entries). | Unit tests + raw SQL imbalanced `COMMIT` test |
| **4** | **Integer Minor Units Only** | PostgreSQL `BIGINT` + JS `bigint` minor units (`$10.50` = `1050n`). FX rates use `1e8` scaled integers with pure-`BigInt` half-even (banker's) rounding. Floats rejected with `400`. | `Money`, `fx-math.ts`, integration float rejection test |
| **5** | **Multi-Currency FX via Clearing Accounts** | One atomic `journal_transaction` with two balanced currency legs routed via `SYSTEM_FX_CLEARING_<SRC>` and `SYSTEM_FX_CLEARING_<TGT>`, linked by `fx_quote_id`. | Integration FX clearing + quote single-use tests |
| **6** | **Schema-per-Module Data Isolation** | 5 dedicated PostgreSQL schemas (`accounts`, `ledger`, `transfers`, `fx_rates`, `audit`) with **zero cross-schema FKs** and **zero cross-schema SQL `JOIN`s**. | SQL migrations `001`–`005` + module repos |
| **7** | **Strict Modular Monolith Boundaries** | Internal folders (`api/`, `application/`, `domain/`, `infrastructure/`) are private; cross-module imports allowed **only** via `index.ts` or `src/shared/`. | `npm run lint:arch` (`dependency-cruiser`, 0 violations) |
| **8** | **Concurrency, Overdraft & Deadlock Prevention** | Deterministic ascending UUID locking (`pg_advisory_lock` + `SELECT ... FOR UPDATE`) + PostgreSQL `SERIALIZABLE` tx with bounded exponential retry + jitter on `40001`/`40P01`. | 50-concurrent double-spend & 50-concurrent A↔B deadlock torture tests |
| **9** | **End-to-End Idempotency (`Idempotency-Key`)** | `SHA256(method + path + canonical_json_body)` checked in Redis (fast-path) and claimed atomically in `transfers.idempotency_keys`: replay (`X-Idempotent-Replayed: true`), mismatch (`422`), in-flight (`409`). | Integration test covering `400`, replay, `422`, `409` |
| **10** | **Transactional Outbox + Inbox + CQRS + Audit Chain** | `LedgerTransactionPosted` written atomically in `ledger.outbox_events`, relayed via `FOR UPDATE SKIP LOCKED`, consumed idempotently via `processed_events` Inbox tables into CQRS projections & SHA-256 hash-chained `audit.audit_logs`. | Duplicate event delivery test + `/v1/audit/reconciliation` |

---

## 3. Data Model & Schema-per-Module Isolation

Each module owns its PostgreSQL schema exclusively. Cross-module references store plain `UUID` identifiers—never cross-schema foreign keys—preserving clean bounded contexts.

```mermaid
erDiagram
    ACCOUNTS_ACCOUNTS {
        uuid id PK
        text owner_id
        text name
        text account_type "ASSET|LIABILITY|EQUITY|REVENUE|EXPENSE"
        varchar currency "USD|EUR|GBP|BDT"
        boolean is_system
        boolean allow_negative
        text status "ACTIVE|FROZEN|CLOSED"
    }
    ACCOUNTS_BALANCE_PROJECTIONS {
        uuid account_id PK
        varchar currency
        bigint balance_minor "CQRS Read Model Only"
        bigint version
    }
    ACCOUNTS_STATEMENT_ENTRIES {
        uuid entry_id PK
        uuid account_id FK
        uuid transaction_id
        text direction
        bigint amount_minor
        bigint signed_delta_minor
    }
    ACCOUNTS_PROCESSED_EVENTS {
        uuid event_id PK "Inbox Deduplication"
        text event_type
    }

    LEDGER_ACCOUNT_LOCKS {
        uuid account_id PK "Deterministic Lock Row"
        varchar currency
        text account_type
        boolean allow_negative
    }
    LEDGER_JOURNAL_TRANSACTIONS {
        uuid id PK "Immutable"
        text reference_id
        text description
        uuid fx_quote_id
        jsonb metadata
    }
    LEDGER_JOURNAL_ENTRIES {
        uuid id PK "Immutable + Deferred Zero-Sum"
        uuid transaction_id FK
        uuid account_id FK
        varchar currency
        text direction "DEBIT|CREDIT"
        bigint amount_minor "CHECK > 0"
    }
    LEDGER_OUTBOX_EVENTS {
        uuid id PK "FOR UPDATE SKIP LOCKED"
        uuid aggregate_id
        text event_type
        jsonb payload
        timestamptz published_at
    }

    TRANSFERS_TRANSFERS {
        uuid id PK
        text type "FUND|WITHDRAW|P2P|FX"
        text status "PENDING|COMPLETED|FAILED"
        uuid source_account_id
        uuid destination_account_id
        bigint source_amount_minor
        bigint target_amount_minor
        uuid fx_quote_id
        uuid journal_transaction_id
        text idempotency_key
    }
    TRANSFERS_IDEMPOTENCY_KEYS {
        text idempotency_key PK
        text request_hash "SHA-256"
        text status "IN_PROGRESS|COMPLETED|FAILED"
        int http_status
        jsonb response_body
    }

    FX_EXCHANGE_RATES {
        varchar base_currency PK
        varchar quote_currency PK
        bigint rate_scaled "1e8 Precision"
        int rate_scale
    }
    FX_QUOTES {
        uuid id PK
        varchar base_currency
        varchar quote_currency
        bigint rate_scaled
        bigint source_amount_minor
        bigint target_amount_minor
        text status "ACTIVE|CONSUMED|EXPIRED"
        timestamptz expires_at "60s TTL"
    }

    AUDIT_LOGS {
        bigserial sequence_no PK "Immutable Hash Chain"
        uuid id UK
        uuid event_id UK
        text event_type
        uuid aggregate_id
        text prev_hash
        text entry_hash "SHA-256"
    }
    AUDIT_PROCESSED_EVENTS {
        uuid event_id PK "Inbox Deduplication"
        text event_type
    }

    ACCOUNTS_ACCOUNTS ||--|| ACCOUNTS_BALANCE_PROJECTIONS : "same-schema FK"
    ACCOUNTS_ACCOUNTS ||--o{ ACCOUNTS_STATEMENT_ENTRIES : "same-schema FK"
    LEDGER_JOURNAL_TRANSACTIONS ||--|{ LEDGER_JOURNAL_ENTRIES : "same-schema FK"
    LEDGER_ACCOUNT_LOCKS ||--o{ LEDGER_JOURNAL_ENTRIES : "same-schema FK"
```

### Accounting Sign Convention (Standard Banking Ledger)

| Account Type | Examples | Normal Balance | `DEBIT` Effect | `CREDIT` Effect |
|---|---|---|---|---|
| `ASSET` | `SYSTEM_TREASURY_<CCY>`, `SYSTEM_FX_CLEARING_<CCY>` | Debit-Normal | `+amount` | `-amount` |
| `LIABILITY` | Customer Wallets (`allow_negative = false`) | Credit-Normal | `-amount` | `+amount` |
| `REVENUE` | `SYSTEM_FEE_REVENUE_<CCY>` | Credit-Normal | `-amount` | `+amount` |
| `EQUITY` | Platform Capital | Credit-Normal | `-amount` | `+amount` |
| `EXPENSE` | Platform Expenses | Debit-Normal | `+amount` | `-amount` |

---

## 4. Double-Entry Accounting & Atomic Multi-Currency FX Clearing

A naive cross-currency transfer (`DEBIT Alice $50 USD`, `CREDIT Karim ৳6,000 BDT`) **breaks the per-currency zero-sum invariant**. Instead, every FX transfer executes as **two balanced currency legs inside ONE atomic `SERIALIZABLE` journal transaction**, routed through dedicated system clearing accounts (`SYSTEM_FX_CLEARING_<CCY>`):

<p align="center">
  <img src="./docs/images/fx-clearing-flow.jpg" alt="Atomic Multi-Currency FX Clearing Flow" width="100%" />
</p>

### Float-Free Deterministic FX Math (`src/modules/fx-rates/domain/fx-math.ts`)

Exchange rates are stored as `BIGINT` scaled by `10^8` (`FX_SCALE_FACTOR = 100_000_000n`). Conversion uses pure `BigInt` **half-even (banker's) rounding**:

- `numerator = sourceAmountMinor * rateScaled`
- `quotient = numerator / 100_000_000n`, `remainder = numerator % 100_000_000n`
- If `2 * remainder < scale` → `quotient`
- If `2 * remainder > scale` → `quotient + 1n`
- If `2 * remainder === scale` (exact tie) → round to nearest even integer (`quotient % 2n === 0n ? quotient : quotient + 1n`)

This guarantees **zero IEEE-754 floating-point drift** across millions of transactions.

---

## 5. Concurrency, Overdraft & Deadlock Prevention

Under heavy contention (e.g., 50 concurrent withdrawals on a single wallet or 50 simultaneous `A → B` and `B → A` transfers), two classic failure modes occur: **double-spend race conditions** and **lock-order deadlocks**.

```mermaid
sequenceDiagram
    autonumber
    participant C1 as Transfer A → B
    participant C2 as Transfer B → A
    participant PG as PostgreSQL 16 (SERIALIZABLE)

    Note over C1,C2: Both sort participating account UUIDs ascending: [min(A,B), max(A,B)]
    C1->>PG: pg_advisory_lock(min) → pg_advisory_lock(max)
    C2->>PG: pg_advisory_lock(min) (waits cleanly — zero deadlock cycle!)
    C1->>PG: BEGIN ISOLATION LEVEL SERIALIZABLE
    C1->>PG: SELECT ... FROM ledger.account_locks WHERE id = ANY($1) ORDER BY account_id ASC FOR UPDATE
    C1->>PG: SUM(journal_entries) → Overdraft check (balance + delta >= 0)
    C1->>PG: INSERT journal_transaction + journal_entries + outbox_event
    C1->>PG: COMMIT (Deferred Zero-Sum Trigger verified!) + unlock
    Note over C2,PG: C2 now acquires locks & takes a fresh SERIALIZABLE snapshot seeing C1's commit
    C2->>PG: BEGIN ISOLATION LEVEL SERIALIZABLE → FOR UPDATE → Overdraft check → COMMIT
```

- **Retry Resilience:** Any `40001` (`serialization_failure`) or `40P01` (`deadlock_detected`) triggers bounded exponential backoff with jitter (up to 5 retries) in `src/modules/ledger/infrastructure/serializable-tx.ts`.
- **Verified Under Torture Tests:**
  - **50 concurrent \$10 withdrawals** against a \$100 wallet → **exactly 10 succeed (`201`)**, **exactly 40 rejected (`422 Insufficient Funds`)**, final balance = `0`, zero `500`s.
  - **50 concurrent bidirectional A↔B transfers** → **50/50 succeed (`201`)**, zero deadlocks, exact conserved balances.

---

## 6. End-to-End Idempotency Design

Every mutating endpoint (`POST /v1/accounts`, `/v1/wallets/fund`, `/v1/wallets/withdraw`, `/v1/transfers`, `/v1/transfers/fx`) requires an `Idempotency-Key` header:

```mermaid
flowchart LR
    REQ["POST + Idempotency-Key"] --> HASH["SHA256(method + path + canonical_json_body)"]
    HASH --> REDIS{"Redis Fast-Path Hit?"}
    REDIS -- "Hit & Same Hash" --> REPLAY["Return Cached Response\nX-Idempotent-Replayed: true"]
    REDIS -- "Hit & Different Hash" --> E422["422 Unprocessable Entity"]
    REDIS -- "Miss" --> CLAIM["Atomic INSERT INTO transfers.idempotency_keys\nON CONFLICT DO NOTHING (IN_PROGRESS)"]
    CLAIM -- "Inserted (Owner)" --> EXEC["Execute Mutation"]
    EXEC -- "Success" --> STORE["Mark COMPLETED + Cache in Redis (TTL 24h)"] --> RES["201 Created"]
    EXEC -- "Error" --> RELEASE["Delete IN_PROGRESS Lock"] --> ERR["RFC 7807 Problem Details"]
    CLAIM -- "Conflict" --> CHECK{"Inspect Existing Row"}
    CHECK -- "Hash Mismatch" --> E422
    CHECK -- "IN_PROGRESS" --> E409["409 Conflict\n(Currently Processing)"]
    CHECK -- "COMPLETED" --> REPLAY
```

---

## 7. Transactional Outbox, CQRS Projections & SHA-256 Audit Chain

Write-side ledger postings never mutate read-model tables directly. Instead, `LedgerTransactionPosted` is committed atomically into `ledger.outbox_events` and relayed asynchronously to idempotent Inbox consumers:

<p align="center">
  <img src="./docs/images/outbox-cqrs-audit.jpg" alt="Transactional Outbox, CQRS Projections, and SHA-256 Audit Hash Chain" width="100%" />
</p>

### Cryptographic Tamper Evidence (`audit.audit_logs`)

Every audit entry computes:

```text
entry_hash = SHA256(prev_hash | event_id | event_type | aggregate_id | canonical_json(payload))
```

Starting from `GENESIS_HASH = "0000...0000"` (64 zeros), each sequential log links to the previous entry's `entry_hash`. Combined with the `BEFORE UPDATE OR DELETE` immutability trigger, any unauthorized alteration breaks the chain and is immediately detected by `GET /v1/audit/reconciliation`.

---

## 8. Automated Architectural Governance (`dependency-cruiser`)

Modular monoliths decay into "big balls of mud" without automated boundary checks. `.dependency-cruiser.cjs` enforces 4 hard CI rules on every build (`npm run lint:arch`):

1. **`no-cross-module-internal-imports`**: A module under `src/modules/<A>/` may **never** import internal files (`api/`, `application/`, `domain/`, `infrastructure/`) of `src/modules/<B>/`—only `src/modules/<B>/index.ts`.
2. **`no-shared-to-modules`**: `src/shared/` must remain strictly domain-agnostic.
3. **`no-domain-to-outer-layers`**: Domain entities and validators cannot depend on `api/`, `application/`, or `infrastructure/`.
4. **`no-circular`**: Zero circular dependencies across the entire codebase.

```bash
$ npm run lint:arch
✔ no dependency violations found (52 modules, 155 dependencies cruised)
```

---

## 9. API Reference & Walkthrough (`curl`)

Interactive OpenAPI 3.1 Swagger docs are served live at **`http://localhost:3000/docs`**.

| Method | Endpoint | `Idempotency-Key` | Description |
|---|---|---|---|
| `GET` | `/health` | Optional | Liveness & readiness check (PostgreSQL 16 + Redis 7) |
| `GET` | `/docs` | Optional | OpenAPI 3.1 Swagger UI |
| `POST` | `/v1/accounts` | **Required** | Create a wallet account (`USD`, `EUR`, `GBP`, `BDT`) |
| `GET` | `/v1/accounts/:id/balance` | Optional | Read CQRS projected balance (`accounts.balance_projections`) |
| `GET` | `/v1/accounts/:id/statement` | Optional | Read paginated account statement (`accounts.statement_entries`) |
| `POST` | `/v1/wallets/fund` | **Required** | Fund wallet from `SYSTEM_TREASURY_<CCY>` |
| `POST` | `/v1/wallets/withdraw` | **Required** | Withdraw from wallet (overdraft-protected) |
| `POST` | `/v1/transfers` | **Required** | Same-currency P2P transfer with optional `fee_minor` |
| `GET` | `/v1/fx/rates` | Optional | List `1e8` scaled-integer exchange rates |
| `POST` | `/v1/fx/quotes` | Optional | Create a 60s TTL locked FX quote (Redis + Postgres) |
| `POST` | `/v1/transfers/fx` | **Required** | Atomic cross-currency FX transfer via system clearing accounts |
| `GET` | `/v1/ledger/transactions/:id` | Optional | Inspect immutable journal transaction and double-entry lines |
| `GET` | `/v1/ledger/trial-balance` | Optional | Compute per-currency trial balance directly from `ledger.journal_entries` |
| `GET` | `/v1/audit/logs` | Optional | Query SHA-256 hash-chained audit trail + chain integrity status |
| `GET` | `/v1/audit/reconciliation` | Optional | Full reconciliation (trial balance, projections vs ledger, hash chain) |

### End-to-End Example Flow

```bash
# 1. Create Alice (USD) and Karim (BDT) wallets
ALICE_ID=$(curl -s -X POST http://localhost:3000/v1/accounts \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: create-alice-usd-1" \
  -d '{"owner_id":"alice","name":"Alice USD Wallet","currency":"USD"}' | jq -r '.id')

KARIM_ID=$(curl -s -X POST http://localhost:3000/v1/accounts \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: create-karim-bdt-1" \
  -d '{"owner_id":"karim","name":"Karim BDT Wallet","currency":"BDT"}' | jq -r '.id')

# 2. Fund Alice with $100.00 (10000 minor units)
curl -s -X POST http://localhost:3000/v1/wallets/fund \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: fund-alice-1" \
  -d "{\"account_id\":\"$ALICE_ID\",\"currency\":\"USD\",\"amount_minor\":\"10000\"}"

# 3. Lock a 60s FX quote: $50.00 USD -> BDT (1 USD = 120.00 BDT => 600000 minor BDT)
QUOTE_ID=$(curl -s -X POST http://localhost:3000/v1/fx/quotes \
  -H "Content-Type: application/json" \
  -d '{"base_currency":"USD","quote_currency":"BDT","source_amount_minor":"5000"}' | jq -r '.id')

# 4. Execute atomic cross-currency FX transfer
curl -s -X POST http://localhost:3000/v1/transfers/fx \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: fx-alice-karim-1" \
  -d "{\"source_account_id\":\"$ALICE_ID\",\"destination_account_id\":\"$KARIM_ID\",\"fx_quote_id\":\"$QUOTE_ID\"}"

# 5. Run full ledger, CQRS projection, and SHA-256 audit reconciliation
curl -s http://localhost:3000/v1/audit/reconciliation | jq .
```

All errors conform to **RFC 7807 (`application/problem+json`)** with `correlation_id` tracing.

---

## 10. Repository Layout

```text
2026-12-21_double-entry-ledger/
├── docs/images/                 # System design architecture diagrams
├── migrations/                  # Explicit raw SQL migrations (001–006)
│   ├── 001_accounts_schema.sql
│   ├── 002_ledger_schema.sql    # Immutability + deferred zero-sum triggers
│   ├── 003_transfers_schema.sql
│   ├── 004_fx_rates_schema.sql
│   ├── 005_audit_schema.sql     # Immutable hash-chained audit logs
│   └── 006_seed_system_accounts.sql
├── src/
│   ├── modules/
│   │   ├── accounts/            # api/, application/, domain/, infrastructure/, index.ts
│   │   ├── ledger/              # api/, application/, domain/, infrastructure/, index.ts
│   │   ├── transfers/           # api/, application/, domain/, infrastructure/, index.ts
│   │   ├── fx-rates/            # api/, application/, domain/, infrastructure/, index.ts
│   │   └── audit/               # api/, application/, domain/, infrastructure/, index.ts
│   ├── shared/                  # config/, db/, errors/, event-bus/, logger/, redis/, types/
│   ├── app.ts                   # Composition root & Fastify app builder
│   └── server.ts                # Process bootstrap, migrations, graceful shutdown
├── tests/
│   ├── unit/                    # Money, zero-sum, half-even FX math, hash chain
│   ├── integration/             # Live Postgres + Redis tests for all 10 laws
│   └── concurrency/             # 50-concurrent double-spend & deadlock torture tests
├── k6/load-test.js              # Mixed CQRS read / P2P / FX load benchmark
├── .dependency-cruiser.cjs      # Automated module boundary enforcement
├── Dockerfile                   # Multi-stage production build
├── docker-compose.yml           # app + postgres:16 + redis:7 + healthchecks
└── Makefile
```

---

## 11. Quick Start, Testing & Load Benchmarking

### Option A: Local Development

```bash
# 1. Start PostgreSQL 16 and Redis 7
make infra

# 2. Install dependencies and apply SQL migrations
npm install
make migrate

# 3. Run strict typecheck, architecture linter, and full test suite
make typecheck
make lint-arch
make test

# 4. Start dev server with hot reload (Swagger UI at http://localhost:3000/docs)
make dev
```

### Option B: Full Docker Stack

```bash
make up
```

### Test Suite Breakdown (`make test`)

| Suite | Command | What It Proves |
|---|---|---|
| **Unit** | `make test-unit` | `Money` BigInt math, zero-sum validator, half-even FX tie-breaking, canonical JSON hashing, SHA-256 chain tamper detection |
| **Integration** | `make test-integration` | Live Postgres 16 immutability & deferred zero-sum triggers, float rejection, full `Idempotency-Key` semantics (`400`/replay/`422`/`409`), P2P + fees, overdraft protection, atomic 4-entry FX clearing, Inbox deduplication, full reconciliation |
| **Concurrency** | `make test-concurrency` | 50 concurrent withdrawals on a \$100 wallet (0 double spends, 0 server errors) + 50 concurrent bidirectional A↔B transfers (50/50 success, 0 deadlocks) |
| **Load Benchmark** | `make bench` | `k6` mixed workload (50% CQRS balance reads, 35% P2P transfers, 15% FX quote + FX transfers; `p(95) < 250ms`, error rate `< 1%`) |
