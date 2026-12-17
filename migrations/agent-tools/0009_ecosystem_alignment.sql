-- Phase 1 Ecosystem Alignment for Tally:
-- 1. Read-only incremental change-feed sequence (`tally_sync_seq`) without altering double-entry triggers
-- 2. Aligned `tally_ai_proposals` & `tally_audit_log` columns matching Sapphire & Almanac
-- 3. Canonical cross-product `tally_external_links` table

CREATE SEQUENCE IF NOT EXISTS tally_sync_seq START 1;

CREATE OR REPLACE FUNCTION tally_bump_sync_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_seq := nextval('tally_sync_seq');
  RETURN NEW;
END $$;

ALTER TABLE tally_financial_accounts ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_journal_events     ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_categories         ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_payees             ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_budgets            ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_subscriptions      ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_holdings           ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_valuations         ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_pay_slips          ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_tax_years          ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');
ALTER TABLE tally_money_flows        ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq');

CREATE INDEX IF NOT EXISTS tally_accounts_by_sync      ON tally_financial_accounts(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_journal_by_sync       ON tally_journal_events(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_categories_by_sync    ON tally_categories(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_payees_by_sync        ON tally_payees(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_budgets_by_sync       ON tally_budgets(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_subscriptions_by_sync ON tally_subscriptions(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_holdings_by_sync      ON tally_holdings(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_valuations_by_sync    ON tally_valuations(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_pay_slips_by_sync     ON tally_pay_slips(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_tax_years_by_sync     ON tally_tax_years(owner_id, sync_seq);
CREATE INDEX IF NOT EXISTS tally_money_flows_by_sync   ON tally_money_flows(owner_id, sync_seq);

DROP TRIGGER IF EXISTS tally_sync_accounts      ON tally_financial_accounts;
CREATE TRIGGER tally_sync_accounts      BEFORE UPDATE ON tally_financial_accounts FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_journal       ON tally_journal_events;
CREATE TRIGGER tally_sync_journal       BEFORE UPDATE ON tally_journal_events     FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_categories    ON tally_categories;
CREATE TRIGGER tally_sync_categories    BEFORE UPDATE ON tally_categories         FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_payees        ON tally_payees;
CREATE TRIGGER tally_sync_payees        BEFORE UPDATE ON tally_payees             FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_budgets       ON tally_budgets;
CREATE TRIGGER tally_sync_budgets       BEFORE UPDATE ON tally_budgets            FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_subscriptions ON tally_subscriptions;
CREATE TRIGGER tally_sync_subscriptions BEFORE UPDATE ON tally_subscriptions      FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_holdings      ON tally_holdings;
CREATE TRIGGER tally_sync_holdings      BEFORE UPDATE ON tally_holdings           FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_valuations    ON tally_valuations;
CREATE TRIGGER tally_sync_valuations    BEFORE UPDATE ON tally_valuations         FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_pay_slips     ON tally_pay_slips;
CREATE TRIGGER tally_sync_pay_slips     BEFORE UPDATE ON tally_pay_slips          FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_tax_years     ON tally_tax_years;
CREATE TRIGGER tally_sync_tax_years     BEFORE UPDATE ON tally_tax_years          FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();
DROP TRIGGER IF EXISTS tally_sync_money_flows   ON tally_money_flows;
CREATE TRIGGER tally_sync_money_flows   BEFORE UPDATE ON tally_money_flows        FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();

ALTER TABLE tally_ai_proposals
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'assistant' CHECK (source IN ('assistant', 'mcp')),
  ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rationale text,
  ADD COLUMN IF NOT EXISTS changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq'),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE tally_ai_proposals
SET summary = coalesce(payload->>'summary', ''),
    changes = coalesce(payload->'changes', '[]'::jsonb)
WHERE summary = '' AND payload IS NOT NULL;

CREATE INDEX IF NOT EXISTS tally_ai_proposals_by_sync ON tally_ai_proposals(owner_id, sync_seq);
DROP TRIGGER IF EXISTS tally_sync_proposals ON tally_ai_proposals;
CREATE TRIGGER tally_sync_proposals BEFORE UPDATE ON tally_ai_proposals FOR EACH ROW EXECUTE FUNCTION tally_bump_sync_seq();

ALTER TABLE tally_audit_log
  ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT 'http',
  ADD COLUMN IF NOT EXISTS decision text NOT NULL DEFAULT 'allowed';

CREATE TABLE IF NOT EXISTS tally_external_links (
  owner_id text NOT NULL,
  id uuid NOT NULL,
  currency text CHECK (currency IS NULL OR currency IN ('INR', 'USD')),
  source_type text NOT NULL CHECK (
    source_type IN ('account', 'transaction', 'holding', 'loan', 'card', 'subscription', 'salary_fy', 'budget', 'money_flow')
  ),
  source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  app text NOT NULL CHECK (app IN ('sapphire', 'almanac', 'tally')),
  entity_type text NOT NULL CHECK (
    (app = 'sapphire' AND entity_type IN ('note', 'work_item', 'project', 'cycle', 'meeting', 'folder')) OR
    (app = 'almanac'  AND entity_type IN ('entry', 'open_loop', 'review', 'entity', 'soul_record', 'vault_item')) OR
    (app = 'tally'    AND entity_type IN ('account', 'transaction', 'holding', 'loan', 'card', 'subscription', 'salary_fy', 'budget', 'money_flow'))
  ),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  relation text NOT NULL DEFAULT 'related' CHECK (
    relation IN ('related', 'promotes_to', 'promoted_from', 'funds_project', 'reimburses', 'evidence_for', 'reviewed_in')
  ),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  url_path text NOT NULL DEFAULT '' CHECK (length(url_path) <= 500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  sync_seq bigint NOT NULL DEFAULT nextval('tally_sync_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (owner_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS tally_external_links_unique_active
  ON tally_external_links (owner_id, source_type, source_id, app, entity_type, external_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tally_external_links_by_source
  ON tally_external_links (owner_id, source_type, source_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tally_external_links_by_app
  ON tally_external_links (owner_id, app, entity_type)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tally_external_links_by_sync
  ON tally_external_links (owner_id, sync_seq);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tally_runtime') THEN
    GRANT USAGE, SELECT ON SEQUENCE tally_sync_seq TO tally_runtime;
    GRANT SELECT, INSERT, UPDATE ON tally_external_links TO tally_runtime;
  END IF;
END $$;
