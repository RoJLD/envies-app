-- Routines (SPEC §4.1, wi-envies-routines): a seventh kind of list, `routines`. Its fields live in the entries' JSON
-- column like every kind's; only the lists' CHECK on the kind changes. SQLite cannot alter a CHECK, so the three
-- tables of the chain lists <- entries <- picks are rebuilt. The kit's migrate runs this file in a transaction with
-- foreign keys on, where `PRAGMA foreign_keys = OFF` does nothing, and dropping a parent table deletes its children's
-- rows (its ON DELETE CASCADE). So each new table first references the new one above it (lists_new <- entries_new <-
-- picks_new), the old tables are dropped leaf first (nothing references them any more), and the renames point the
-- references at the final names (SQLite rewrites them on a rename). The same file runs on D1.

CREATE TABLE lists_new (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('courses', 'achats', 'jeux', 'experiences', 'voyages', 'objectifs', 'routines')),
  name       TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE entries_new (
  id             TEXT PRIMARY KEY,
  list_id        TEXT NOT NULL REFERENCES lists_new(id) ON DELETE CASCADE,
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

CREATE TABLE picks_new (
  event_id   TEXT PRIMARY KEY,
  entry_id   TEXT NOT NULL REFERENCES entries_new(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT,
  picked_at  TEXT NOT NULL
);

INSERT INTO lists_new (id, user_id, kind, name, position, created_at, updated_at)
  SELECT id, user_id, kind, name, position, created_at, updated_at FROM lists;
INSERT INTO entries_new (id, list_id, user_id, titre, note, lien, tags, priorite, statut, recompense, duree, position, fields, fields_version, created_at, updated_at)
  SELECT id, list_id, user_id, titre, note, lien, tags, priorite, statut, recompense, duree, position, fields, fields_version, created_at, updated_at FROM entries;
INSERT INTO picks_new (event_id, entry_id, user_id, session_id, picked_at)
  SELECT event_id, entry_id, user_id, session_id, picked_at FROM picks;

DROP TABLE picks;
DROP TABLE entries;
DROP TABLE lists;

ALTER TABLE lists_new RENAME TO lists;
ALTER TABLE entries_new RENAME TO entries;
ALTER TABLE picks_new RENAME TO picks;

CREATE INDEX lists_user ON lists(user_id, position);
CREATE INDEX entries_list ON entries(list_id, position);
CREATE INDEX entries_reward ON entries(user_id, recompense, statut);
CREATE INDEX picks_user ON picks(user_id, picked_at);
