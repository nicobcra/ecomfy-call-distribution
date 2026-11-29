CREATE TABLE IF NOT EXISTS agents (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'offline'
             CHECK (status IN ('available', 'busy', 'offline')),
  campaigns  TEXT[] NOT NULL DEFAULT '{}',
  verticals  TEXT[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS calls (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_call_id TEXT NOT NULL UNIQUE,
  from_number      TEXT NOT NULL,
  campaign         TEXT NOT NULL,
  vertical         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'received'
                   CHECK (status IN ('received', 'queued', 'ringing',
                     'assigned', 'completed', 'no_answer',
                     'abandoned', 'no_agents')),
  agent_id         INTEGER REFERENCES agents(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  ringing_at       TIMESTAMPTZ,
  assigned_at      TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ
);