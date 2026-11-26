CREATE TABLE organizations (
  id uuid PRIMARY KEY,
  slug varchar(64) NOT NULL UNIQUE,
  plan_tier varchar(32) NOT NULL DEFAULT 'free',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  email varchar(255) NOT NULL UNIQUE,
  full_name varchar(120) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role varchar(32) NOT NULL
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id),
  provider_customer_id varchar(128) NOT NULL,
  status varchar(32) NOT NULL,
  current_period_end timestamptz NOT NULL
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  amount_cents integer NOT NULL,
  currency char(3) NOT NULL DEFAULT 'USD',
  paid_at timestamptz
);
