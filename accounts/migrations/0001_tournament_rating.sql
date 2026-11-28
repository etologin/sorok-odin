CREATE TABLE IF NOT EXISTS tournament_awards (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  place INTEGER NOT NULL CHECK (place BETWEEN 1 AND 4),
  points INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, account_id)
);

DROP TRIGGER IF EXISTS apply_ranked_result;

CREATE TRIGGER apply_ranked_result
AFTER UPDATE OF winner ON ranked_matches
WHEN OLD.winner IS NULL AND NEW.winner IS NOT NULL
  AND NEW.room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'
BEGIN
  UPDATE accounts
  SET rating = rating + 25, wins = wins + 1
  WHERE id IN (SELECT value FROM json_each(NEW.roster) WHERE CAST(key AS INTEGER) % 2 = NEW.winner);

  UPDATE accounts
  SET rating = max(0, rating - 25), losses = losses + 1
  WHERE id IN (SELECT value FROM json_each(NEW.roster) WHERE CAST(key AS INTEGER) % 2 <> NEW.winner);
END;
