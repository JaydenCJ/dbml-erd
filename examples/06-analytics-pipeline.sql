CREATE TABLE projects (
  id uuid PRIMARY KEY,
  write_key varchar(64) NOT NULL UNIQUE,
  domain varchar(255) NOT NULL
);

CREATE TABLE visitor_sessions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  started_at timestamptz NOT NULL,
  referrer_host varchar(255)
);

CREATE TABLE page_events (
  id bigint PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES visitor_sessions(id),
  path varchar(512) NOT NULL,
  duration_ms integer NOT NULL,
  occurred_at timestamptz NOT NULL
);

CREATE TABLE conversion_goals (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  goal_name varchar(96) NOT NULL
);
