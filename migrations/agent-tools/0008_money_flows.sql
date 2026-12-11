-- Money flow trails: trace where specific funds came from, how they moved across
-- accounts/investments, and whether pass-through/reimbursable money was settled.
CREATE TABLE IF NOT EXISTS tally_money_flows (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  kind text NOT NULL DEFAULT 'transfer_chain'
    CHECK (kind IN ('transfer_chain','pass_through','investment_route','reimbursement','other')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','settled','archived')),
  counterparty text,
  exclude_from_pnl boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id)
);
CREATE INDEX IF NOT EXISTS tally_money_flows_by_owner
  ON tally_money_flows(owner_id, currency, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS tally_money_flow_links (
  owner_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('INR','USD')),
  id uuid NOT NULL,
  flow_id uuid NOT NULL,
  event_id uuid NOT NULL,
  parent_link_id uuid,
  role text NOT NULL DEFAULT 'hop'
    CHECK (role IN ('source','hop','destination','return')),
  allocated_minor bigint CHECK (allocated_minor IS NULL OR allocated_minor > 0),
  step_order integer NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, currency, id),
  UNIQUE (owner_id, currency, flow_id, event_id),
  FOREIGN KEY (owner_id, currency, flow_id)
    REFERENCES tally_money_flows(owner_id, currency, id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, currency, event_id)
    REFERENCES tally_journal_events(owner_id, currency, id),
  FOREIGN KEY (owner_id, currency, parent_link_id)
    REFERENCES tally_money_flow_links(owner_id, currency, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS tally_money_flow_links_by_flow
  ON tally_money_flow_links(owner_id, currency, flow_id, step_order, created_at);
CREATE INDEX IF NOT EXISTS tally_money_flow_links_by_event
  ON tally_money_flow_links(owner_id, currency, event_id);

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='tally_runtime') THEN
   GRANT SELECT,INSERT,UPDATE,DELETE ON tally_money_flows,tally_money_flow_links TO tally_runtime;
 END IF;
END $$;
