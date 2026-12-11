-- Subscription tracking and account balance reconciliation.
-- Extends journal event_kind with non-P&L 'reconciliation' entries posted against opening_equity.
ALTER TABLE tally_journal_events DROP CONSTRAINT IF EXISTS tally_journal_events_event_kind_check;
ALTER TABLE tally_journal_events ADD CONSTRAINT tally_journal_events_event_kind_check
  CHECK (event_kind IN ('opening','opening_correction','reconciliation','income','expense','transfer','card_payment','loan_borrowing','loan_payment','refund','reversal'));

CREATE TABLE IF NOT EXISTS tally_subscriptions (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  merchant_key text NOT NULL,
  account_id uuid,
  category_id text NOT NULL DEFAULT 'expense:Subscriptions',
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  frequency text NOT NULL CHECK (frequency IN ('weekly','monthly','quarterly','yearly')),
  anchor_day integer NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
  next_billing_date date NOT NULL,
  last_billed_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  auto_pay boolean NOT NULL DEFAULT true,
  trial_ends_on date,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id)
);
CREATE INDEX IF NOT EXISTS tally_subscriptions_by_owner ON tally_subscriptions(owner_id, currency, status, next_billing_date);

CREATE TABLE IF NOT EXISTS tally_subscription_dismissals (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  merchant_key text NOT NULL,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, merchant_key)
);

CREATE TABLE IF NOT EXISTS tally_balance_reconciliations (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  as_of date NOT NULL,
  expected_minor bigint NOT NULL,
  ledger_minor bigint NOT NULL,
  difference_minor bigint NOT NULL,
  resolution text NOT NULL CHECK (resolution IN ('matched','opening_adjusted','adjustment_posted','transaction_added','valuation_updated','deferred')),
  event_id uuid,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id)
);
CREATE INDEX IF NOT EXISTS tally_balance_reconciliations_by_account ON tally_balance_reconciliations(owner_id, currency, account_id, as_of DESC, created_at DESC);

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='tally_runtime') THEN
   GRANT SELECT,INSERT,UPDATE,DELETE ON tally_subscriptions,tally_subscription_dismissals,tally_balance_reconciliations TO tally_runtime;
 END IF;
END $$;
