CREATE TABLE IF NOT EXISTS server_room_checkpoints (
  room TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  seated INTEGER NOT NULL,
  phase TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS room_checkpoint_expiry ON server_room_checkpoints (updated_at);

CREATE TABLE IF NOT EXISTS ranked_match_checkpoints (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  host_seat INTEGER NOT NULL,
  roster TEXT NOT NULL,
  names TEXT NOT NULL,
  game TEXT NOT NULL,
  version INTEGER NOT NULL,
  collect_at INTEGER NOT NULL,
  winner INTEGER,
  saved_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS match_checkpoint_expiry ON ranked_match_checkpoints (saved_at);

CREATE TRIGGER IF NOT EXISTS checkpoint_room_insert
AFTER INSERT ON server_rooms WHEN NEW.phase <> 'lobby'
BEGIN
  INSERT OR REPLACE INTO server_room_checkpoints
  VALUES (NEW.room, NEW.host, NEW.seated, NEW.phase, NEW.updated_at, NEW.version, NEW.state);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_room_update
AFTER UPDATE ON server_rooms
WHEN NEW.phase <> 'lobby' AND (
  NEW.phase <> OLD.phase
  OR json_extract(NEW.state, '$.revision') IS NOT json_extract(OLD.state, '$.revision')
  OR json_extract(NEW.state, '$.seats') IS NOT json_extract(OLD.state, '$.seats')
  OR json_extract(NEW.state, '$.bots') IS NOT json_extract(OLD.state, '$.bots')
  OR NOT EXISTS (
    SELECT 1 FROM server_room_checkpoints WHERE room = NEW.room AND updated_at > NEW.updated_at - 300000
  )
)
BEGIN
  INSERT OR REPLACE INTO server_room_checkpoints
  VALUES (NEW.room, NEW.host, NEW.seated, NEW.phase, NEW.updated_at, NEW.version, NEW.state);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_room_lobby
AFTER UPDATE OF phase ON server_rooms
WHEN NEW.phase = 'lobby' AND OLD.phase <> 'lobby'
BEGIN
  DELETE FROM server_room_checkpoints WHERE room = NEW.room;
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_match_insert
AFTER INSERT ON ranked_matches
BEGIN
  INSERT OR REPLACE INTO ranked_match_checkpoints
  VALUES (NEW.id, NEW.room, NEW.host_seat, NEW.roster, NEW.names, NEW.game,
    NEW.version, NEW.collect_at, NEW.winner, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_match_update
AFTER UPDATE ON ranked_matches
BEGIN
  INSERT OR REPLACE INTO ranked_match_checkpoints
  VALUES (NEW.id, NEW.room, NEW.host_seat, NEW.roster, NEW.names, NEW.game,
    NEW.version, NEW.collect_at, NEW.winner, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;

INSERT OR IGNORE INTO server_room_checkpoints
SELECT room, host, seated, phase, updated_at, version, state FROM server_rooms WHERE phase <> 'lobby';

INSERT OR IGNORE INTO ranked_match_checkpoints
SELECT id, room, host_seat, roster, names, game, version, collect_at, winner,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM ranked_matches WHERE winner IS NULL;
