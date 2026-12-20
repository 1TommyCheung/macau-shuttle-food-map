-- Multi-property directory & scoped MCP token table
CREATE TABLE IF NOT EXISTS properties (
  slug TEXT PRIMARY KEY,
  custom_domain TEXT UNIQUE,
  title TEXT NOT NULL,
  hub_name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  property_slug TEXT NOT NULL,      -- '*' for global or specific slug e.g. 'one-oasis'
  token_hash TEXT NOT NULL UNIQUE,  -- hex SHA-256 hash of bearer token
  scope TEXT NOT NULL CHECK (scope IN ('read', 'plan', 'admin')),
  label TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens(token_hash);

INSERT OR IGNORE INTO properties (slug, title, hub_name, is_public, created_at)
VALUES (
  'one-oasis',
  'Macau Shuttle & Food Adventure',
  'One Oasis',
  1,
  '2026-12-20T00:00:00Z'
);
