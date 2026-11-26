CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY,
  code varchar(32) NOT NULL UNIQUE,
  account_type varchar(16) NOT NULL,
  currency char(3) NOT NULL
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY,
  idempotency_key varchar(128) NOT NULL UNIQUE,
  posted_at timestamptz NOT NULL DEFAULT now(),
  memo text
);

CREATE TABLE ledger_postings (
  id uuid PRIMARY KEY,
  entry_id uuid NOT NULL REFERENCES journal_entries(id),
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  direction varchar(6) NOT NULL,
  amount_minor bigint NOT NULL
);
