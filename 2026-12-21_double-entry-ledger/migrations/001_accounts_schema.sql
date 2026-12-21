CREATE SCHEMA IF NOT EXISTS accounts;

CREATE TABLE IF NOT EXISTS accounts.accounts (
  id UUID PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
  currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  allow_negative BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounts_owner_currency
  ON accounts.accounts (owner_id, currency);

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_system_name
  ON accounts.accounts (name)
  WHERE is_system = TRUE;

-- Asynchronous CQRS Read Model ONLY (never written inside the ledger write transaction)
CREATE TABLE IF NOT EXISTS accounts.balance_projections (
  account_id UUID PRIMARY KEY REFERENCES accounts.accounts(id),
  currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  balance_minor BIGINT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Denormalized CQRS statement read model so accounts module never queries ledger schema
CREATE TABLE IF NOT EXISTS accounts.statement_entries (
  entry_id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts.accounts(id),
  transaction_id UUID NOT NULL,
  currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  signed_delta_minor BIGINT NOT NULL,
  description TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_statement_entries_account_occurred
  ON accounts.statement_entries (account_id, occurred_at DESC, entry_id DESC);

-- Idempotent Inbox table for CQRS event consumers
CREATE TABLE IF NOT EXISTS accounts.processed_events (
  event_id UUID PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
