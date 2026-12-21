CREATE SCHEMA IF NOT EXISTS fx_rates;

CREATE TABLE IF NOT EXISTS fx_rates.exchange_rates (
  base_currency VARCHAR(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  quote_currency VARCHAR(3) NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
  rate_scaled BIGINT NOT NULL CHECK (rate_scaled > 0),
  rate_scale INTEGER NOT NULL DEFAULT 8 CHECK (rate_scale = 8),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (base_currency, quote_currency),
  CHECK (base_currency <> quote_currency)
);

CREATE TABLE IF NOT EXISTS fx_rates.fx_quotes (
  id UUID PRIMARY KEY,
  base_currency VARCHAR(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  quote_currency VARCHAR(3) NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
  rate_scaled BIGINT NOT NULL CHECK (rate_scaled > 0),
  rate_scale INTEGER NOT NULL DEFAULT 8 CHECK (rate_scale = 8),
  source_amount_minor BIGINT NOT NULL CHECK (source_amount_minor > 0),
  target_amount_minor BIGINT NOT NULL CHECK (target_amount_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fx_quotes_expires_at
  ON fx_rates.fx_quotes (expires_at);
