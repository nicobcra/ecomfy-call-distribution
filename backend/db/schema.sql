CREATE TABLE IF NOT EXISTS agents (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'offline'
             CHECK (status IN ('available', 'busy', 'offline')),
  campaigns  TEXT[] NOT NULL DEFAULT '{}',
  verticals  TEXT[] NOT NULL DEFAULT '{}'
);