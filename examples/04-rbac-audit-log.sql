CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name varchar(120) NOT NULL
);

CREATE TABLE roles (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name varchar(64) NOT NULL
);

CREATE TABLE permissions (
  id uuid PRIMARY KEY,
  scope varchar(64) NOT NULL UNIQUE
);

CREATE TABLE role_permissions (
  id uuid PRIMARY KEY,
  role_id uuid NOT NULL REFERENCES roles(id),
  permission_id uuid NOT NULL REFERENCES permissions(id)
);

CREATE TABLE audit_events (
  id bigint PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_id uuid NOT NULL,
  action varchar(96) NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
