-- OctoClient API schema (D1).
-- Mirrors the tables the Python service kept in loadouts.db, plus a `media`
-- reference so chat images live as blobs in Durable Object storage.

CREATE TABLE IF NOT EXISTS players (
  uuid     TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  lname    TEXT NOT NULL UNIQUE,
  secret   TEXT NOT NULL,
  created  INTEGER NOT NULL,
  seen     INTEGER NOT NULL DEFAULT 0,
  presence TEXT NOT NULL DEFAULT 'online',
  detail   TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS friends (
  owner TEXT NOT NULL,
  other TEXT NOT NULL,
  state TEXT NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (owner, other)
);
CREATE INDEX IF NOT EXISTS friends_other ON friends (other, state);

CREATE TABLE IF NOT EXISTS messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  sender    TEXT NOT NULL,
  recipient TEXT NOT NULL,
  body      TEXT NOT NULL DEFAULT '',
  media     TEXT,
  sent      INTEGER NOT NULL,
  read      INTEGER NOT NULL DEFAULT 0,
  edited    INTEGER NOT NULL DEFAULT 0,
  kind      TEXT NOT NULL DEFAULT 'text'
);
CREATE INDEX IF NOT EXISTS messages_pair ON messages (recipient, id);
CREATE INDEX IF NOT EXISTS messages_sender ON messages (sender, id);

CREATE TABLE IF NOT EXISTS typing (
  owner TEXT NOT NULL,
  other TEXT NOT NULL,
  at    INTEGER NOT NULL,
  PRIMARY KEY (owner, other)
);

CREATE TABLE IF NOT EXISTS groups (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL,
  owner   TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL,
  uuid     TEXT NOT NULL,
  joined   INTEGER NOT NULL,
  PRIMARY KEY (group_id, uuid)
);
CREATE INDEX IF NOT EXISTS group_members_uuid ON group_members (uuid);

CREATE TABLE IF NOT EXISTS group_messages (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL,
  sender   TEXT NOT NULL,
  body     TEXT NOT NULL DEFAULT '',
  media    TEXT,
  sent     INTEGER NOT NULL,
  edited   INTEGER NOT NULL DEFAULT 0,
  kind     TEXT NOT NULL DEFAULT 'text'
);
CREATE INDEX IF NOT EXISTS group_messages_group ON group_messages (group_id, id);

CREATE TABLE IF NOT EXISTS group_read (
  group_id INTEGER NOT NULL,
  uuid     TEXT NOT NULL,
  last_id  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, uuid)
);

CREATE TABLE IF NOT EXISTS group_typing (
  group_id INTEGER NOT NULL,
  uuid     TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (group_id, uuid)
);

CREATE TABLE IF NOT EXISTS loadouts (
  uuid    TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  loadout TEXT NOT NULL,
  updated REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS skins (
  uuid    TEXT PRIMARY KEY,
  skin    TEXT NOT NULL,
  model   TEXT NOT NULL,
  updated REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS launcher_loadouts (
  uuid      TEXT PRIMARY KEY,
  modules   TEXT NOT NULL,
  selection TEXT NOT NULL,
  updated   REAL NOT NULL
);
