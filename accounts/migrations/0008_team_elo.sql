CREATE TABLE IF NOT EXISTS rating_results (
  source TEXT NOT NULL CHECK (source IN ('match', 'correction')),
  result_id TEXT NOT NULL,
  roster TEXT NOT NULL CHECK (json_array_length(roster) = 4),
  winner INTEGER NOT NULL CHECK (winner IN (0, 1)),
  points INTEGER CHECK (points BETWEEN 1 AND 32),
  PRIMARY KEY (source, result_id)
);

-- Remember results already settled under the old 25-point rule, including checkpoint-only games.
-- A populated points column is a receipt; only a new result with no points can change accounts.
INSERT OR IGNORE INTO rating_results (source, result_id, roster, winner, points)
SELECT 'match', id, roster, winner, 25 FROM ranked_matches
WHERE winner IS NOT NULL AND room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]';

INSERT OR IGNORE INTO rating_results (source, result_id, roster, winner, points)
SELECT 'match', id, roster, winner, 25 FROM ranked_match_checkpoints
WHERE winner IS NOT NULL AND room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]';

INSERT OR IGNORE INTO rating_results (source, result_id, roster, winner, points)
SELECT 'correction', id, json_array(winner_a, loser_a, winner_b, loser_b), 0, 25 FROM rating_corrections;

CREATE TRIGGER IF NOT EXISTS settle_team_elo
AFTER INSERT ON rating_results
WHEN NEW.points IS NULL
BEGIN
  -- Freeze a single delta from all four pre-result ratings before updating either team.
  -- The difference in pair sums divided by 800 equals the difference in averages divided by 400.
  UPDATE rating_results SET points = (
    SELECT CASE WHEN count(DISTINCT a.id) = 4 THEN
      max(1, min(32, round(32.0 / (1.0 + pow(10.0,
        sum(CASE WHEN seat.key % 2 = NEW.winner THEN a.rating ELSE -a.rating END) / 800.0)))))
      ELSE raise(ABORT, 'Ranked result requires four distinct accounts') END
    FROM json_each(NEW.roster) AS seat JOIN accounts AS a ON a.id = seat.value
  ) WHERE source = NEW.source AND result_id = NEW.result_id;

  UPDATE accounts
  SET rating = rating + (SELECT points FROM rating_results WHERE source = NEW.source AND result_id = NEW.result_id),
    wins = wins + 1
  WHERE id IN (SELECT value FROM json_each(NEW.roster) WHERE key % 2 = NEW.winner);

  UPDATE accounts
  SET rating = max(0, rating - (SELECT points FROM rating_results WHERE source = NEW.source AND result_id = NEW.result_id)),
    losses = losses + 1
  WHERE id IN (SELECT value FROM json_each(NEW.roster) WHERE key % 2 <> NEW.winner);
END;

DROP TRIGGER IF EXISTS apply_ranked_result;
CREATE TRIGGER apply_ranked_result
AFTER UPDATE OF winner ON ranked_matches
WHEN OLD.winner IS NULL AND NEW.winner IS NOT NULL
  AND NEW.room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'
BEGIN
  INSERT INTO rating_results (source, result_id, roster, winner)
  VALUES ('match', NEW.id, NEW.roster, NEW.winner)
  ON CONFLICT (source, result_id) DO NOTHING;
END;

DROP TRIGGER IF EXISTS apply_rating_correction;
CREATE TRIGGER apply_rating_correction
AFTER INSERT ON rating_corrections
BEGIN
  INSERT INTO rating_results (source, result_id, roster, winner)
  VALUES ('correction', NEW.id, json_array(NEW.winner_a, NEW.loser_a, NEW.winner_b, NEW.loser_b), 0)
  ON CONFLICT (source, result_id) DO NOTHING;
END;
