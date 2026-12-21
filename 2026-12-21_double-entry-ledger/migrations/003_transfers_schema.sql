CREATE SCHEMA IF NOT EXISTS transfers;

CREATE TABLE IF NOT EXISTS transfers.transfers (
  id UUID PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('FUND', 'WITHDRAW', 'P2P', 'FX')),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
  source_account_id UUID,
  destination_account_id UUID,
  source_currency VARCHAR(3) NOT NULL CHECK (source_currency ~ '^[A-Z]{3}$'),
  source_amount_minor BIGINT NOT NULL CHECK (source_amount_minor > 0),
  target_currency VARCHAR(3) NOT NULL CHECK (target_currency ~ '^[A-Z]{3}$'),
  target_amount_minor BIGINT NOT NULL CHECK (target_amount_minor > 0),
  fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  fx_quote_id UUID,
  journal_transaction_id UUID,
  idempotency_key TEXT NOT NULL,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transfers_idempotency_key
  ON transfers.transfers (idempotency_key);

CREATE INDEX IF NOT EXISTS idx_transfers_created_at
  ON transfers.transfers (created_at DESC);

-- Law 9: End-to-End Idempotency Store
CREATE TABLE IF NOT EXISTS transfers.idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
  http_status INTEGER,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
  ON transfers.idempotency_keys (expires_at);
