import type { Step } from './migrate.ts'

/**
 * Step 1: the ledger's four tables (ADR 0005's stores, ADR 0007's `rev`).
 * Ids are client-generated text and never defaulted. `v` is the record's
 * format version; `rev` is the server-owned edit counter. Only the
 * household is a foreign key: that a payer or a split member belongs to the
 * household is the write contract (ADR 0007, decision 7), not SQL.
 */
const SQL = `
CREATE TABLE households (
  id text PRIMARY KEY,
  v smallint NOT NULL,
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  name text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  archived_at timestamptz
);

CREATE TABLE members (
  id text PRIMARY KEY,
  v smallint NOT NULL,
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  household_id text NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  name text NOT NULL,
  position integer NOT NULL,
  joined_on date NOT NULL,
  left_on date
);

CREATE TABLE expenses (
  id text PRIMARY KEY,
  v smallint NOT NULL,
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  household_id text NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  description text NOT NULL,
  date date NOT NULL,
  category text NOT NULL,
  payer_id text NOT NULL,
  split jsonb NOT NULL,
  receipt jsonb,
  receipt_key text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE settlements (
  id text PRIMARY KEY,
  v smallint NOT NULL,
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  household_id text NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  from_id text NOT NULL,
  to_id text NOT NULL,
  amount integer NOT NULL,
  date date NOT NULL,
  note text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX members_household_id ON members (household_id);
CREATE INDEX expenses_household_id ON expenses (household_id);
CREATE INDEX settlements_household_id ON settlements (household_id);
CREATE INDEX expenses_receipt_key ON expenses (household_id, receipt_key)
  WHERE receipt_key IS NOT NULL;
`

export const schemaV1: Step = {
  version: 1,
  name: 'create the ledger tables',
  up: async (client) => {
    await client.query(SQL)
  },
}
