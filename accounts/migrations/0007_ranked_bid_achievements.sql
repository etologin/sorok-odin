CREATE TABLE IF NOT EXISTS ranked_bid_achievements (
  match_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  bid INTEGER NOT NULL CHECK (bid BETWEEN 7 AND 13),
  achieved_at INTEGER,
  PRIMARY KEY (match_id, round_number, account_id)
);

CREATE INDEX IF NOT EXISTS ranked_bid_achievements_account ON ranked_bid_achievements(account_id);

CREATE VIEW IF NOT EXISTS ranked_bid_achievement_source AS
SELECT m.id AS match_id, json_extract(h.value, '$.number') AS round_number, a.id AS account_id,
  bid.value AS bid, json_extract(h.value, '$.completedAt') AS achieved_at, h.key AS history_index
FROM ranked_matches AS m CROSS JOIN json_each(m.game, '$.history') AS h
CROSS JOIN json_each(h.value, '$.bids') AS bid JOIN json_each(m.roster) AS seat ON seat.key = bid.key
JOIN accounts AS a ON a.id = seat.value
WHERE bid.type = 'integer' AND bid.value BETWEEN 7 AND 13
  AND json_extract(h.value, '$.tricks[' || bid.key || ']') >= bid.value
  AND json_type(h.value, '$.number') = 'integer';

INSERT OR IGNORE INTO ranked_bid_achievements (match_id, round_number, account_id, bid, achieved_at)
SELECT match_id, round_number, account_id, bid, achieved_at FROM ranked_bid_achievement_source;

CREATE TRIGGER IF NOT EXISTS restore_ranked_bid_achievements
AFTER INSERT ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > 0
BEGIN
  INSERT OR IGNORE INTO ranked_bid_achievements (match_id, round_number, account_id, bid, achieved_at)
  SELECT match_id, round_number, account_id, bid, achieved_at FROM ranked_bid_achievement_source WHERE match_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS record_ranked_bid_achievements
AFTER UPDATE OF game ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > coalesce(json_array_length(OLD.game, '$.history'), 0)
BEGIN
  INSERT OR IGNORE INTO ranked_bid_achievements (match_id, round_number, account_id, bid, achieved_at)
  SELECT match_id, round_number, account_id, bid, achieved_at FROM ranked_bid_achievement_source
  WHERE match_id = NEW.id AND history_index >= coalesce(json_array_length(OLD.game, '$.history'), 0);
END;
