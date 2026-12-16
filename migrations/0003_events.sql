-- Events, attendance, and the voting rooms PNMs were copied to.

CREATE TABLE event (
  id          TEXT PRIMARY KEY,
  chapter_id  TEXT NOT NULL,
  cycle_id    TEXT NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  place       TEXT NOT NULL,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER NOT NULL CHECK (ends_at > starts_at),
  created_at  INTEGER NOT NULL,
  UNIQUE (chapter_id, cycle_id, id),
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id)
);
CREATE INDEX idx_event_start ON event (chapter_id, cycle_id, starts_at);

CREATE TABLE attendance (
  chapter_id  TEXT NOT NULL,
  cycle_id    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  pnm_id      TEXT NOT NULL,
  method      TEXT NOT NULL CHECK (method IN ('code', 'helper')),
  recorded_by TEXT,
  at          INTEGER NOT NULL,
  PRIMARY KEY (event_id, pnm_id),
  FOREIGN KEY (chapter_id, cycle_id, event_id) REFERENCES event (chapter_id, cycle_id, id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, cycle_id, pnm_id) REFERENCES pnm (chapter_id, cycle_id, id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, recorded_by) REFERENCES membership (chapter_id, id)
) WITHOUT ROWID; -- Read every few seconds during an event, and this halves the rows read.
CREATE INDEX idx_attendance_pnm ON attendance (pnm_id);

-- Set for people imported, or let in at the door, until they confirm their email.
ALTER TABLE pnm ADD COLUMN unconfirmed INTEGER NOT NULL DEFAULT 0 CHECK (unconfirmed IN (0, 1));
-- The event someone signed up at, so confirming their email also checks them in.
ALTER TABLE pending_registration ADD COLUMN event_id TEXT REFERENCES event (id) ON DELETE SET NULL;
CREATE INDEX idx_pending_event ON pending_registration (event_id, email, created_at);

-- Which rooms hold a copy of a PNM, so erasing reaches them. The id is the one used inside the room.
CREATE TABLE room_copy (
  room_code  TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Null until everyone is in the room. Erasing someone waits for it, so a copy can't arrive afterwards.
  loaded_at  INTEGER,
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id),
  FOREIGN KEY (chapter_id, created_by) REFERENCES membership (chapter_id, id)
);
CREATE TABLE room_copy_pnm (
  room_code   TEXT NOT NULL REFERENCES room_copy (room_code) ON DELETE CASCADE,
  -- No cascade, so nobody can be erased while a room still has them.
  pnm_id      TEXT NOT NULL REFERENCES pnm (id),
  room_pnm_id TEXT NOT NULL,
  PRIMARY KEY (room_code, pnm_id)
);
CREATE INDEX idx_room_copy_pnm ON room_copy_pnm (pnm_id);
