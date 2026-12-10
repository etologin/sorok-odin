CREATE TABLE IF NOT EXISTS table_push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  member_key TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  native INTEGER NOT NULL DEFAULT 0 CHECK (native IN (0, 1))
);
CREATE INDEX IF NOT EXISTS table_push_room ON table_push_subscriptions(room, owner_key, member_key);

-- A restorable room keeps its subscriptions while its live row is missing.
CREATE TRIGGER IF NOT EXISTS clear_closed_table_push AFTER DELETE ON server_rooms
WHEN NOT EXISTS (SELECT 1 FROM server_room_checkpoints WHERE room=OLD.room)
BEGIN
  DELETE FROM table_push_subscriptions WHERE room=OLD.room;
END;
CREATE TRIGGER IF NOT EXISTS clear_expired_table_push AFTER DELETE ON server_room_checkpoints
WHEN NOT EXISTS (SELECT 1 FROM server_rooms WHERE room=OLD.room)
BEGIN
  DELETE FROM table_push_subscriptions WHERE room=OLD.room;
END;
