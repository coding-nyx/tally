-- Tally v3 core schema. Additive: the journal tables from 0002/0003 stay the
-- source of truth for money movement. Everything that used to live inside the
-- workspace JSON document gets a real table. The old tables are left in place
-- for rollback and are no longer written by the application.

-- The owner no longer needs a workspace document row.
ALTER TABLE tally_financial_accounts DROP CONSTRAINT IF EXISTS tally_financial_accounts_owner_id_fkey;
ALTER TABLE tally_journal_events DROP CONSTRAINT IF EXISTS tally_journal_events_owner_id_fkey;
ALTER TABLE tally_source_files DROP CONSTRAINT IF EXISTS tally_source_files_owner_id_fkey;
ALTER TABLE tally_migration_batches DROP CONSTRAINT IF EXISTS tally_migration_batches_owner_id_fkey;

-- Investment accounts are journal accounts too, so contributions are transfers.
ALTER TABLE tally_financial_accounts DROP CONSTRAINT IF EXISTS tally_financial_accounts_account_type_check;
ALTER TABLE tally_financial_accounts ADD CONSTRAINT tally_financial_accounts_account_type_check
  CHECK (account_type IN ('bank','cash','credit_card','loan','investment'));

-- Editable, non-financial metadata beside the immutable journal.
ALTER TABLE tally_journal_events
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS payee_id uuid,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS source_fingerprint text,
  ADD COLUMN IF NOT EXISTS import_row_id uuid,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;
UPDATE tally_journal_events SET note = coalesce(document->>'note',''), created_at = coalesce(to_timestamp((document->>'createdAt')::numeric/1000), created_at) WHERE note IS NULL;
ALTER TABLE tally_journal_events ALTER COLUMN note SET DEFAULT '';
CREATE INDEX IF NOT EXISTS tally_journal_fingerprint ON tally_journal_events(owner_id,currency,source_fingerprint) WHERE source_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS tally_journal_related ON tally_journal_events(owner_id,currency,related_event_id) WHERE related_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tally_postings_category ON tally_journal_postings(owner_id,currency,category_id) WHERE category_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tally_categories (
  owner_id text NOT NULL,
  id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('income','expense')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  icon text,
  color text,
  parent_id text,
  archived boolean NOT NULL DEFAULT false,
  builtin boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tally_categories_name ON tally_categories(owner_id, kind, lower(name));

CREATE TABLE IF NOT EXISTS tally_payees (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  normalized text NOT NULL,
  default_category_id text,
  default_account_id uuid,
  use_count integer NOT NULL DEFAULT 0,
  last_used date,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  UNIQUE (owner_id, currency, normalized)
);

CREATE TABLE IF NOT EXISTS tally_rules (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  pattern text NOT NULL CHECK (length(pattern) BETWEEN 1 AND 200),
  match_kind text NOT NULL DEFAULT 'contains' CHECK (match_kind IN ('contains','regex','equals')),
  category_id text,
  payee_name text,
  account_id uuid,
  transfer_account_id uuid,
  priority integer NOT NULL DEFAULT 100,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','learned','ai')),
  hits integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_budgets (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  month text NOT NULL CHECK (month = '*' OR month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  category_id text NOT NULL,
  limit_minor bigint NOT NULL CHECK (limit_minor > 0),
  PRIMARY KEY (owner_id, currency, month, category_id)
);

CREATE TABLE IF NOT EXISTS tally_settings (
  owner_id text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE IF NOT EXISTS tally_card_bills (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  statement_date date NOT NULL,
  due_date date NOT NULL,
  total_due_minor bigint NOT NULL CHECK (total_due_minor >= 0),
  minimum_due_minor bigint NOT NULL DEFAULT 0 CHECK (minimum_due_minor >= 0),
  import_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  UNIQUE (owner_id, currency, account_id, statement_date),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_loan_terms (
  owner_id text NOT NULL,
  currency text NOT NULL,
  account_id uuid NOT NULL,
  principal_minor bigint NOT NULL CHECK (principal_minor > 0),
  annual_rate_bps integer NOT NULL CHECK (annual_rate_bps BETWEEN 0 AND 100000),
  tenure_months integer NOT NULL CHECK (tenure_months BETWEEN 1 AND 600),
  emi_minor bigint NOT NULL CHECK (emi_minor > 0),
  first_emi_date date NOT NULL,
  lender text,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, account_id),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_holdings (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('mutual_fund','stock','etf','gold','fixed_deposit','recurring_deposit','ppf','epf','nps','bond','crypto','real_estate','other')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  identifier text,
  archived boolean NOT NULL DEFAULT false,
  maturity_date date,
  expected_rate_bps integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_valuations (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  holding_id uuid NOT NULL,
  date date NOT NULL,
  units numeric(24,6),
  cost_minor bigint NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  value_minor bigint NOT NULL CHECK (value_minor >= 0),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, holding_id) REFERENCES tally_holdings(owner_id, currency, id)
);
CREATE INDEX IF NOT EXISTS tally_valuations_by_holding ON tally_valuations(owner_id, currency, holding_id, date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS tally_imports (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  file_id uuid,
  kind text NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank','card','loan','investment')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','committed','cancelled')),
  profile text,
  headers jsonb NOT NULL DEFAULT '[]',
  mapping jsonb,
  period_from date,
  period_to date,
  opening_minor bigint,
  closing_minor bigint,
  bill jsonb,
  warnings jsonb NOT NULL DEFAULT '[]',
  row_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, account_id) REFERENCES tally_financial_accounts(owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, file_id) REFERENCES tally_source_files(owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_import_rows (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  import_id uuid NOT NULL,
  row_number integer NOT NULL,
  raw jsonb NOT NULL DEFAULT '[]',
  date date,
  movement_minor bigint,
  description text NOT NULL DEFAULT '',
  reference text,
  balance_minor bigint,
  fingerprint text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','duplicate','matched','excluded','posted','error')),
  error text,
  kind text CHECK (kind IN ('expense','income','transfer','card_payment','loan_payment','loan_borrowing','refund','opening')),
  category_id text,
  payee_name text,
  counter_account_id uuid,
  match_event_id uuid,
  match_confidence integer,
  event_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, import_id) REFERENCES tally_imports(owner_id, currency, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS tally_import_rows_by_import ON tally_import_rows(owner_id, currency, import_id, row_number);
CREATE INDEX IF NOT EXISTS tally_import_rows_fingerprint ON tally_import_rows(owner_id, currency, fingerprint) WHERE fingerprint IS NOT NULL;

CREATE TABLE IF NOT EXISTS tally_pay_slips (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  employer text NOT NULL DEFAULT '',
  pay_date date NOT NULL,
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  net_minor bigint NOT NULL CHECK (net_minor >= 0),
  components jsonb NOT NULL DEFAULT '{}',
  deductions jsonb NOT NULL DEFAULT '{}',
  tds_minor bigint NOT NULL DEFAULT 0,
  event_id uuid,
  file_id uuid,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_tax_years (
  owner_id text NOT NULL,
  fy text NOT NULL CHECK (fy ~ '^\d{4}-\d{2}$'),
  regime text NOT NULL DEFAULT 'new' CHECK (regime IN ('new','old')),
  declarations jsonb NOT NULL DEFAULT '{}',
  other_income_minor bigint NOT NULL DEFAULT 0,
  advance_tax_minor bigint NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, fy)
);

CREATE TABLE IF NOT EXISTS tally_recurring (
  owner_id text NOT NULL,
  currency text NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL,
  template jsonb NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('weekly','monthly','quarterly','yearly')),
  next_date date NOT NULL,
  last_posted date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id)
);

CREATE TABLE IF NOT EXISTS tally_ai_conversations (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL DEFAULT 'New conversation',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);
CREATE TABLE IF NOT EXISTS tally_ai_messages (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  seq integer NOT NULL,
  role text NOT NULL CHECK (role IN ('system','user','assistant','tool')),
  content text NOT NULL DEFAULT '',
  tool_calls jsonb,
  tool_call_id text,
  name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, conversation_id) REFERENCES tally_ai_conversations(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS tally_ai_messages_seq ON tally_ai_messages(owner_id, conversation_id, seq);
CREATE TABLE IF NOT EXISTS tally_ai_proposals (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);

CREATE TABLE IF NOT EXISTS tally_idempotency (
  owner_id text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);

CREATE TABLE IF NOT EXISTS tally_audit_log (
  owner_id text NOT NULL,
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  action text NOT NULL,
  entity text,
  entity_id text,
  detail jsonb
);
CREATE INDEX IF NOT EXISTS tally_audit_by_owner ON tally_audit_log(owner_id, id DESC);

-- Runtime role: the application reads and writes the new tables, edits journal
-- metadata/categories in place, and never deletes journal rows.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='tally_runtime') THEN
   GRANT SELECT,INSERT,UPDATE,DELETE ON tally_categories,tally_payees,tally_rules,tally_budgets,tally_settings,
     tally_card_bills,tally_loan_terms,tally_holdings,tally_valuations,tally_imports,tally_import_rows,
     tally_pay_slips,tally_tax_years,tally_recurring,tally_ai_conversations,tally_ai_messages,tally_ai_proposals,
     tally_idempotency,tally_audit_log TO tally_runtime;
   GRANT USAGE,SELECT ON SEQUENCE tally_audit_log_id_seq TO tally_runtime;
   GRANT SELECT,INSERT,UPDATE ON tally_financial_accounts,tally_journal_events TO tally_runtime;
   GRANT SELECT,INSERT,UPDATE ON tally_journal_postings TO tally_runtime;
   GRANT SELECT,INSERT ON tally_source_files TO tally_runtime;
 END IF;
END $$;
