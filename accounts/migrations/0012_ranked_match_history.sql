CREATE TABLE IF NOT EXISTS ranked_history_games (
  source TEXT NOT NULL,
  result_id TEXT NOT NULL,
  names TEXT NOT NULL,
  played_at INTEGER,
  played_on TEXT,
  winner INTEGER NOT NULL,
  deltas TEXT NOT NULL,
  PRIMARY KEY (source, result_id)
) WITHOUT ROWID;

-- This primary key serves both membership and the newest-first page cursor.
CREATE TABLE IF NOT EXISTS ranked_history_members (
  account_id TEXT NOT NULL,
  sort_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  result_id TEXT NOT NULL,
  seat INTEGER NOT NULL,
  PRIMARY KEY (account_id, sort_at DESC, source DESC, result_id DESC)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS index_ranked_history_members
AFTER INSERT ON ranked_history_games
BEGIN
  INSERT INTO ranked_history_members (account_id, sort_at, source, result_id, seat)
  SELECT s.value, coalesce(NEW.played_at, unixepoch(NEW.played_on) * 1000, r.rowid), NEW.source, NEW.result_id, s.key
  FROM rating_results AS r CROSS JOIN json_each(r.roster) AS s
  WHERE r.source = NEW.source AND r.result_id = NEW.result_id;
END;

-- The ordinary match and its checkpoint represent the same ledger entry.
CREATE VIEW IF NOT EXISTS ranked_history_source AS
SELECT r.source, r.result_id, r.roster, r.winner, r.points,
  coalesce(m.names, b.names, (
    SELECT json_group_object(s.key, coalesce(a.display_name, a.login, 'Игрок'))
    FROM json_each(r.roster) AS s LEFT JOIN accounts AS a ON a.id = s.value
  )) AS names,
  coalesce(json_extract(m.game, '$.finishedAt'), json_extract(b.game, '$.finishedAt'),
    json_extract(m.game, '$.history[#-1].completedAt'), json_extract(b.game, '$.history[#-1].completedAt')) AS played_at,
  date(c.played_on) AS played_on
FROM rating_results AS r
LEFT JOIN ranked_matches AS m ON r.source = 'match' AND m.id = r.result_id
LEFT JOIN ranked_match_checkpoints AS b ON r.source = 'match' AND b.id = r.result_id
LEFT JOIN rating_corrections AS c ON r.source = 'correction' AND c.id = r.result_id
WHERE r.points IS NOT NULL;

-- At this step the shared result points are fixed and all four balances are still pre-game.
CREATE TRIGGER IF NOT EXISTS record_ranked_history
AFTER UPDATE OF points ON rating_results
WHEN OLD.points IS NULL AND NEW.points IS NOT NULL
BEGIN
  INSERT INTO ranked_history_games (source, result_id, names, played_at, played_on, winner, deltas)
  SELECT h.source, h.result_id, h.names, h.played_at, h.played_on, h.winner,
    (SELECT json_group_object(s.key, CASE WHEN s.key % 2 = h.winner THEN h.points ELSE -min(a.rating, h.points) END)
     FROM json_each(h.roster) AS s JOIN accounts AS a ON a.id = s.value)
  FROM ranked_history_source AS h WHERE h.source = NEW.source AND h.result_id = NEW.result_id;
END;

-- Old receipts contain the team's nominal points. A losing player could have hit zero.
-- If every win/loss is accounted for and the nominal losses reconcile exactly to the
-- account balance after known capped losses are included, every remaining loss was full.
WITH seats AS MATERIALIZED (
  SELECT r.source, r.result_id, r.points, s.key AS seat, s.value AS account_id,
    (s.key % 2 = r.winner) AS won,
    CASE WHEN receipt.balances IS NOT NULL THEN
      json_extract(receipt.balances, '$[' || s.key || '][1]') - json_extract(receipt.balances, '$[' || s.key || '][0]')
    WHEN s.key % 2 = r.winner THEN r.points END AS known_delta
  FROM rating_results AS r CROSS JOIN json_each(r.roster) AS s
  LEFT JOIN match_rating_changes AS receipt ON r.source = 'match' AND receipt.match_id = r.result_id
  WHERE r.points IS NOT NULL
), reconciled AS (
  SELECT s.account_id FROM seats AS s JOIN accounts AS a ON a.id = s.account_id
  GROUP BY s.account_id
  HAVING sum(s.won) = a.wins AND count(*) - sum(s.won) = a.losses
    AND 1000 + sum(coalesce(s.known_delta, -s.points)) = a.rating
), changes AS (
  SELECT s.source, s.result_id, json_group_object(s.seat,
    coalesce(s.known_delta, CASE WHEN ok.account_id IS NOT NULL THEN -s.points END)) AS deltas
  FROM seats AS s LEFT JOIN reconciled AS ok ON ok.account_id = s.account_id
  GROUP BY s.source, s.result_id
)
INSERT OR IGNORE INTO ranked_history_games (source, result_id, names, played_at, played_on, winner, deltas)
SELECT h.source, h.result_id, h.names, h.played_at, h.played_on, h.winner, changes.deltas
FROM changes JOIN ranked_history_source AS h USING (source, result_id);
