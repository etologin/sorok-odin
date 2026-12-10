CREATE TABLE IF NOT EXISTS match_rating_changes (
  match_id TEXT PRIMARY KEY,
  balances TEXT NOT NULL CHECK (json_array_length(balances) = 4)
);

-- Settlement has fixed the points at this step and has yet to update either team.
-- Save in seat order so a later match or a renamed account cannot change this result.
CREATE TRIGGER IF NOT EXISTS record_match_rating_changes
AFTER UPDATE OF points ON rating_results
WHEN NEW.source = 'match' AND OLD.points IS NULL AND NEW.points IS NOT NULL
BEGIN
  INSERT INTO match_rating_changes (match_id, balances)
  SELECT NEW.result_id, json_group_array(json_array(before_rating, after_rating))
  FROM (
    SELECT a.rating AS before_rating,
      CASE WHEN seat.key % 2 = NEW.winner THEN a.rating + NEW.points
        ELSE max(0, a.rating - NEW.points) END AS after_rating
    FROM json_each(NEW.roster) AS seat JOIN accounts AS a ON a.id = seat.value
    ORDER BY seat.key
  );
END;
