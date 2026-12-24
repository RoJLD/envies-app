-- Envies' schema v1 (SPEC §2, ADR « Envies' data model and its reward pool on the hub's bus »): the users, their
-- lists (six kinds), the entries with their common columns and each kind's own fields as versioned JSON, the picks
-- App Focus reports, and the outbox's applied events. The same file runs on SQLite (the kit's migrate) and D1.

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE lists (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('courses', 'achats', 'jeux', 'experiences', 'voyages', 'objectifs')),
  name       TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX lists_user ON lists(user_id, position);

CREATE TABLE entries (
  id             TEXT PRIMARY KEY,
  list_id        TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  titre          TEXT NOT NULL,
  note           TEXT,
  lien           TEXT,
  tags           TEXT NOT NULL DEFAULT '[]',          -- a JSON array of words
  priorite       TEXT NOT NULL DEFAULT 'normale' CHECK (priorite IN ('haute', 'normale', 'basse')),
  statut         TEXT NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'fait', 'abandonne')),
  recompense     INTEGER NOT NULL DEFAULT 0 CHECK (recompense IN (0, 1)),
  duree          INTEGER,                             -- minutes the reward takes
  position       INTEGER NOT NULL DEFAULT 0,
  fields         TEXT NOT NULL DEFAULT '{}',          -- the kind's own fields (src/core/model.ts checks them)
  fields_version INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX entries_list ON entries(list_id, position);
CREATE INDEX entries_reward ON entries(user_id, recompense, statut);

-- A reward the owner picked in App Focus (hub/focus/recompense_choisie), once per event id (QoS 1 may deliver twice).
CREATE TABLE picks (
  event_id   TEXT PRIMARY KEY,
  entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT,
  picked_at  TEXT NOT NULL
);
CREATE INDEX picks_user ON picks(user_id, picked_at);

-- The offline outbox's events (POST /api/events), each client id applied once per user.
CREATE TABLE events (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  type       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('applied', 'refused')),
  applied_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
