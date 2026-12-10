-- Replace the 32-point ceiling on receipts. Copy history before installing
-- the settlement trigger so old results retain their actual points.
CREATE TABLE rating_results_new (
  source TEXT NOT NULL CHECK (source IN ('match', 'correction')),
  result_id TEXT NOT NULL,
  roster TEXT NOT NULL CHECK (json_array_length(roster) = 4),
  winner INTEGER NOT NULL CHECK (winner IN (0, 1)),
  points INTEGER CHECK (points >= 1),
  PRIMARY KEY (source, result_id)
);

INSERT INTO rating_results_new (source, result_id, roster, winner, points)
SELECT source, result_id, roster, winner, points FROM rating_results;

DROP TRIGGER apply_ranked_result;
DROP TRIGGER apply_rating_correction;
DROP TABLE rating_results;
ALTER TABLE rating_results_new RENAME TO rating_results;

CREATE TRIGGER settle_team_elo
AFTER INSERT ON rating_results
WHEN NEW.points IS NULL
BEGIN
  -- Freeze a single delta from all four pre-result ratings before updating either team.
  -- Each pair has two players: (winner average - loser average) / 40 is the signed sum / 80.
  UPDATE rating_results SET points = (
    SELECT CASE WHEN count(DISTINCT a.id) = 4 THEN
      max(1, round(25 - sum(CASE WHEN seat.key % 2 = NEW.winner THEN a.rating ELSE -a.rating END) / 80.0))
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

CREATE TRIGGER apply_ranked_result
AFTER UPDATE OF winner ON ranked_matches
WHEN OLD.winner IS NULL AND NEW.winner IS NOT NULL
  AND NEW.room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'
BEGIN
  INSERT INTO rating_results (source, result_id, roster, winner)
  VALUES ('match', NEW.id, NEW.roster, NEW.winner)
  ON CONFLICT (source, result_id) DO NOTHING;
END;

CREATE TRIGGER apply_rating_correction
AFTER INSERT ON rating_corrections
BEGIN
  INSERT INTO rating_results (source, result_id, roster, winner)
  VALUES ('correction', NEW.id, json_array(NEW.winner_a, NEW.loser_a, NEW.winner_b, NEW.loser_b), 0)
  ON CONFLICT (source, result_id) DO NOTHING;
END;
