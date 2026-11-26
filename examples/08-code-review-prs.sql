CREATE TABLE repositories (
  id uuid PRIMARY KEY,
  owner_slug varchar(64) NOT NULL,
  repo_name varchar(96) NOT NULL
);

CREATE TABLE pull_requests (
  id uuid PRIMARY KEY,
  repo_id uuid NOT NULL REFERENCES repositories(id),
  pr_number integer NOT NULL,
  title varchar(255) NOT NULL,
  state varchar(16) NOT NULL
);

CREATE TABLE review_comments (
  id uuid PRIMARY KEY,
  pr_id uuid NOT NULL REFERENCES pull_requests(id),
  file_path varchar(512) NOT NULL,
  line_no integer NOT NULL,
  body text NOT NULL
);

CREATE TABLE check_runs (
  id uuid PRIMARY KEY,
  pr_id uuid NOT NULL REFERENCES pull_requests(id),
  suite_name varchar(96) NOT NULL,
  conclusion varchar(32)
);
