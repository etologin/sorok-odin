ALTER TABLE accounts ADD COLUMN display_name TEXT;
ALTER TABLE accounts ADD COLUMN avatar TEXT;

CREATE TABLE IF NOT EXISTS sticker_chunks (
  sticker_id TEXT NOT NULL REFERENCES account_stickers(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (sticker_id, part)
);
