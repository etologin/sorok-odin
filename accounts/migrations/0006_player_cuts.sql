CREATE TABLE IF NOT EXISTS ranked_round_cuts (
  match_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  cuts TEXT NOT NULL,
  chances TEXT NOT NULL,
  PRIMARY KEY (match_id, round_number)
);

CREATE TRIGGER IF NOT EXISTS restore_ranked_round_cuts
AFTER INSERT ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > 0
BEGIN
  INSERT OR IGNORE INTO ranked_round_cuts (match_id, round_number, cuts, chances)
  SELECT NEW.id, json_extract(hand.value, '$.number'), hand.value -> '$.cuts', hand.value -> '$.cutChances'
  FROM json_each(NEW.game, '$.history') AS hand
  WHERE json_array_length(hand.value, '$.cuts') = 4 AND json_array_length(hand.value, '$.cutChances') = 4;
END;

CREATE TRIGGER IF NOT EXISTS record_ranked_round_cuts
AFTER UPDATE OF game ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > coalesce(json_array_length(OLD.game, '$.history'), 0)
BEGIN
  INSERT OR IGNORE INTO ranked_round_cuts (match_id, round_number, cuts, chances)
  SELECT NEW.id, json_extract(hand.value, '$.number'), hand.value -> '$.cuts', hand.value -> '$.cutChances'
  FROM json_each(NEW.game, '$.history') AS hand
  WHERE hand.key >= coalesce(json_array_length(OLD.game, '$.history'), 0)
    AND json_array_length(hand.value, '$.cuts') = 4 AND json_array_length(hand.value, '$.cutChances') = 4;
END;
