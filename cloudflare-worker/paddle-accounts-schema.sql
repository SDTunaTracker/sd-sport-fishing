-- Paddletracker accounts (D1 database paddle_accounts). Separate from every Tuna Tracker database.
-- Apply with: npx wrangler d1 execute paddle_accounts --remote --file cloudflare-worker/paddle-accounts-schema.sql

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,          -- random id, never shown
  email       TEXT NOT NULL UNIQUE,      -- lowercased
  created     INTEGER NOT NULL,
  paddler_id  TEXT UNIQUE,               -- the paddler page this account has claimed (one account per page)
  claimed_at  INTEGER,
  bio         TEXT,
  home        TEXT,                      -- home break / where they train
  boards      TEXT,
  ig          TEXT,                      -- Instagram handle, no @
  strava      TEXT,                      -- Strava athlete id (digits)
  photo       TEXT,                      -- R2 key of the profile photo
  season      TEXT,                      -- JSON: My season race list [{race, dist}]
  updated     INTEGER
);

CREATE TABLE IF NOT EXISTS codes (
  email    TEXT PRIMARY KEY,
  hash     TEXT NOT NULL,                -- SHA-256 of secret + email + code; the code itself is never stored
  expires  INTEGER NOT NULL,
  tries    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  hash     TEXT PRIMARY KEY,             -- SHA-256 of the cookie value
  user_id  TEXT NOT NULL,
  created  INTEGER NOT NULL,
  expires  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Sign-in code sends, for rate limits (k = 'e:' + email or 'i:' + hashed IP). Rows older than a day are pruned.
CREATE TABLE IF NOT EXISTS sends (
  k   TEXT NOT NULL,
  ts  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sends_k ON sends(k, ts);

-- What changed on public pages, for the owner's review list (claims, photos, profile edits, undo).
CREATE TABLE IF NOT EXISTS log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       INTEGER NOT NULL,
  user_id  TEXT NOT NULL,
  action   TEXT NOT NULL,                -- claim | unclaim | photo | profile | removed
  detail   TEXT
);
CREATE INDEX IF NOT EXISTS log_ts ON log(ts);
