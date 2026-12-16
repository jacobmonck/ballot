-- Chapters, members, cycles and registration. Times are milliseconds since 1970.
-- Links between chapter-owned rows include chapter_id, so one chapter's row can't point into another's.

CREATE TABLE chapter (
  id            TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  member_word   TEXT NOT NULL DEFAULT 'member',
  time_zone     TEXT NOT NULL,
  contact_name  TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE membership (
  id           TEXT PRIMARY KEY,
  chapter_id   TEXT NOT NULL REFERENCES chapter (id),
  user_id      TEXT NOT NULL REFERENCES "user" (id),
  display_name TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
  created_at   INTEGER NOT NULL,
  ended_at     INTEGER,
  UNIQUE (chapter_id, id),
  UNIQUE (chapter_id, user_id)
);
CREATE INDEX idx_membership_user ON membership (user_id);

CREATE TABLE membership_role (
  chapter_id    TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'chair', 'helper')),
  PRIMARY KEY (chapter_id, membership_id, role),
  FOREIGN KEY (chapter_id, membership_id) REFERENCES membership (chapter_id, id) ON DELETE CASCADE
);

CREATE TABLE invitation (
  id         TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapter (id),
  email      TEXT NOT NULL,
  name       TEXT NOT NULL,
  roles      TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_invitation_pending ON invitation (chapter_id, email) WHERE status = 'pending';
CREATE INDEX idx_invitation_email ON invitation (email);

CREATE TABLE audit_log (
  id                  TEXT PRIMARY KEY,
  chapter_id          TEXT NOT NULL REFERENCES chapter (id),
  actor_membership_id TEXT,
  action              TEXT NOT NULL,
  target_id           TEXT,
  at                  INTEGER NOT NULL,
  FOREIGN KEY (chapter_id, actor_membership_id) REFERENCES membership (chapter_id, id)
);
CREATE INDEX idx_audit_chapter ON audit_log (chapter_id, at);

CREATE TABLE cycle (
  id          TEXT PRIMARY KEY,
  chapter_id  TEXT NOT NULL REFERENCES chapter (id),
  name        TEXT NOT NULL,
  apply_token TEXT NOT NULL UNIQUE,
  opens_at    INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL CHECK (deadline_at > opens_at),
  closed_at   INTEGER,
  created_at  INTEGER NOT NULL,
  UNIQUE (chapter_id, id)
);

CREATE TABLE registration_form (
  id         TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  version    INTEGER NOT NULL,
  questions  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (cycle_id, version),
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id)
);

CREATE TABLE person (
  id                TEXT PRIMARY KEY,
  chapter_id        TEXT NOT NULL REFERENCES chapter (id),
  email             TEXT NOT NULL,
  email_verified_at INTEGER,
  user_id           TEXT REFERENCES "user" (id),
  created_at        INTEGER NOT NULL,
  UNIQUE (chapter_id, id),
  UNIQUE (chapter_id, email)
);

-- The row is written before the file, so every stored file can be found and erased.
CREATE TABLE photo (
  id           TEXT PRIMARY KEY,
  chapter_id   TEXT NOT NULL REFERENCES chapter (id),
  r2_key       TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (chapter_id, id)
);

CREATE TABLE pnm (
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL,
  cycle_id       TEXT NOT NULL,
  person_id      TEXT NOT NULL,
  name           TEXT NOT NULL,
  preferred_name TEXT,
  photo_id       TEXT,
  form_version   INTEGER NOT NULL,
  answers        TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'form' CHECK (source IN ('form', 'import')),
  status         TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'withdrawn')),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (cycle_id, person_id),
  UNIQUE (chapter_id, cycle_id, id),
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id),
  FOREIGN KEY (chapter_id, person_id) REFERENCES person (chapter_id, id),
  FOREIGN KEY (chapter_id, photo_id) REFERENCES photo (chapter_id, id)
);
CREATE INDEX idx_pnm_directory ON pnm (chapter_id, cycle_id, name);
CREATE INDEX idx_pnm_person ON pnm (person_id);
CREATE INDEX idx_pnm_photo ON pnm (photo_id);

-- A submission waits here until its emailed code is entered. Several may exist for one email.
CREATE TABLE pending_registration (
  id             TEXT PRIMARY KEY,
  chapter_id     TEXT NOT NULL,
  cycle_id       TEXT NOT NULL,
  email          TEXT NOT NULL,
  name           TEXT NOT NULL,
  preferred_name TEXT,
  photo_id       TEXT NOT NULL,
  form_version   INTEGER NOT NULL,
  answers        TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id),
  FOREIGN KEY (chapter_id, photo_id) REFERENCES photo (chapter_id, id)
);
CREATE INDEX idx_pending_created ON pending_registration (created_at);
CREATE INDEX idx_pending_photo ON pending_registration (photo_id);

-- A code belongs to the browser that asked for it. Without pending_id it only signs a PNM back in.
CREATE TABLE pnm_code (
  id         TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  email      TEXT NOT NULL,
  pending_id TEXT REFERENCES pending_registration (id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id)
);
CREATE INDEX idx_code_pending ON pnm_code (pending_id);
CREATE INDEX idx_code_expires ON pnm_code (expires_at);

CREATE TABLE pnm_session (
  token_hash TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  pnm_id     TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (chapter_id, cycle_id, pnm_id) REFERENCES pnm (chapter_id, cycle_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_pnm_session_pnm ON pnm_session (pnm_id);

-- Emails sent per day, by chapter and by address. Addresses are stored as an HMAC.
CREATE TABLE send_count (
  scope        TEXT NOT NULL,
  day          TEXT NOT NULL,
  sent         INTEGER NOT NULL,
  last_sent_at INTEGER NOT NULL,
  PRIMARY KEY (scope, day)
);
