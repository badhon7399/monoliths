CREATE SCHEMA IF NOT EXISTS ledger;

-- Deterministic lock rows (no mutable balance column!)
CREATE TABLE IF NOT EXISTS ledger.account_locks (
  account_id UUID PRIMARY KEY,
  currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
  allow_negative BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger.journal_transactions (
  id UUID PRIMARY KEY,
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  fx_quote_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journal_transactions_reference
  ON ledger.journal_transactions (reference_id);

CREATE INDEX IF NOT EXISTS idx_journal_transactions_created_at
  ON ledger.journal_transactions (created_at DESC);

CREATE TABLE IF NOT EXISTS ledger.journal_entries (
  id UUID PRIMARY KEY,
  transaction_id UUID NOT NULL REFERENCES ledger.journal_transactions(id),
  account_id UUID NOT NULL REFERENCES ledger.account_locks(account_id),
  currency VARCHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_tx
  ON ledger.journal_entries (transaction_id);

CREATE INDEX IF NOT EXISTS idx_journal_entries_account_currency
  ON ledger.journal_entries (account_id, currency);

-- Transactional Outbox table
CREATE TABLE IF NOT EXISTS ledger.outbox_events (
  id UUID PRIMARY KEY,
  aggregate_id UUID NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbox_events_unpublished
  ON ledger.outbox_events (created_at ASC)
  WHERE published_at IS NULL;

-- Law 2: Append-Only Immutable Ledger Trigger
CREATE OR REPLACE FUNCTION ledger.prevent_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Ledger tables are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_transactions_immutable ON ledger.journal_transactions;
CREATE TRIGGER trg_journal_transactions_immutable
BEFORE UPDATE OR DELETE ON ledger.journal_transactions
FOR EACH ROW
EXECUTE FUNCTION ledger.prevent_mutation();

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON ledger.journal_entries;
CREATE TRIGGER trg_journal_entries_immutable
BEFORE UPDATE OR DELETE ON ledger.journal_entries
FOR EACH ROW
EXECUTE FUNCTION ledger.prevent_mutation();

-- Law 3: Strict Double-Entry Zero-Sum Deferred Constraint Trigger
CREATE OR REPLACE FUNCTION ledger.enforce_zero_sum_transaction()
RETURNS TRIGGER AS $$
DECLARE
  v_entry_count INTEGER;
  v_imbalanced_currency VARCHAR(3);
BEGIN
  SELECT COUNT(*) INTO v_entry_count
  FROM ledger.journal_entries
  WHERE transaction_id = NEW.transaction_id;

  IF v_entry_count < 2 THEN
    RAISE EXCEPTION 'Double-entry violation: transaction % has fewer than 2 entries (found %)',
      NEW.transaction_id, v_entry_count;
  END IF;

  SELECT currency INTO v_imbalanced_currency
  FROM ledger.journal_entries
  WHERE transaction_id = NEW.transaction_id
  GROUP BY currency
  HAVING
    SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END)
    <>
    SUM(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END)
  LIMIT 1;

  IF v_imbalanced_currency IS NOT NULL THEN
    RAISE EXCEPTION 'Double-entry zero-sum violation: transaction % is imbalanced for currency %',
      NEW.transaction_id, v_imbalanced_currency;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_zero_sum ON ledger.journal_entries;
CREATE CONSTRAINT TRIGGER trg_ledger_zero_sum
AFTER INSERT ON ledger.journal_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION ledger.enforce_zero_sum_transaction();
