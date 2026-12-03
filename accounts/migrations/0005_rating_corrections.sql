CREATE TABLE IF NOT EXISTS rating_corrections (
  id TEXT PRIMARY KEY,
  played_on TEXT NOT NULL,
  winner_a TEXT NOT NULL REFERENCES accounts(id),
  winner_b TEXT NOT NULL REFERENCES accounts(id),
  loser_a TEXT NOT NULL REFERENCES accounts(id),
  loser_b TEXT NOT NULL REFERENCES accounts(id),
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (winner_a <> winner_b AND loser_a <> loser_b
    AND winner_a NOT IN (loser_a, loser_b) AND winner_b NOT IN (loser_a, loser_b))
);

CREATE TRIGGER IF NOT EXISTS apply_rating_correction
AFTER INSERT ON rating_corrections
BEGIN
  UPDATE accounts SET rating = rating + 25, wins = wins + 1 WHERE id IN (NEW.winner_a, NEW.winner_b);
  UPDATE accounts SET rating = max(0, rating - 25), losses = losses + 1 WHERE id IN (NEW.loser_a, NEW.loser_b);
END;
