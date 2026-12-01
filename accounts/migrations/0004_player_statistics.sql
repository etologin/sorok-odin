CREATE TABLE IF NOT EXISTS player_match_stats (
  match_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  rounds INTEGER NOT NULL,
  bid_total INTEGER NOT NULL,
  trick_total INTEGER NOT NULL,
  met_bid INTEGER NOT NULL,
  own_rounds INTEGER NOT NULL,
  own_bid_total INTEGER NOT NULL,
  other_rounds INTEGER NOT NULL,
  other_bid_total INTEGER NOT NULL,
  PRIMARY KEY (match_id, account_id)
);

CREATE INDEX IF NOT EXISTS player_match_stats_account ON player_match_stats(account_id);

CREATE VIEW IF NOT EXISTS player_match_stats_source AS
WITH played AS (
  SELECT games.id AS match_id, games.roster,
    hand.value -> '$.bids' AS bids, hand.value -> '$.tricks' AS tricks,
    CASE WHEN json_type(games.game, '$.dealer') = 'integer'
      AND json_type(games.game, '$.number') = 'integer'
      AND json_type(hand.value, '$.number') = 'integer'
      THEN ((json_extract(games.game, '$.dealer') + 1
        - (json_extract(games.game, '$.number') - json_extract(hand.value, '$.number'))) % 4 + 4) % 4
    END AS trump_seat
  FROM ranked_matches AS games CROSS JOIN json_each(games.game, '$.history') AS hand
  WHERE json_array_length(hand.value, '$.bids') = 4
    AND json_array_length(hand.value, '$.tricks') = 4
), seats AS (
  SELECT match_id, a.id AS account_id, member.key AS seat, trump_seat,
    json_extract(bids, '$[' || member.key || ']') AS bid,
    json_extract(tricks, '$[' || member.key || ']') AS tricks
  FROM played CROSS JOIN json_each(roster) AS member JOIN accounts AS a ON a.id = member.value
)
SELECT match_id, account_id, count(*) AS rounds,
  sum(bid) AS bid_total, sum(tricks) AS trick_total, sum(tricks >= bid) AS met_bid,
  sum(CASE WHEN seat = trump_seat THEN 1 ELSE 0 END) AS own_rounds,
  sum(CASE WHEN seat = trump_seat THEN bid ELSE 0 END) AS own_bid_total,
  sum(CASE WHEN seat <> trump_seat THEN 1 ELSE 0 END) AS other_rounds,
  sum(CASE WHEN seat <> trump_seat THEN bid ELSE 0 END) AS other_bid_total
FROM seats WHERE bid BETWEEN 2 AND 13 AND tricks BETWEEN 0 AND 13
GROUP BY match_id, account_id;

INSERT OR REPLACE INTO player_match_stats SELECT * FROM player_match_stats_source;

CREATE TRIGGER IF NOT EXISTS restore_player_match_stats
AFTER INSERT ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > 0
BEGIN
  INSERT OR REPLACE INTO player_match_stats
  SELECT * FROM player_match_stats_source WHERE match_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS update_player_match_stats
AFTER UPDATE OF game ON ranked_matches
WHEN coalesce(json_array_length(NEW.game, '$.history'), 0) > coalesce(json_array_length(OLD.game, '$.history'), 0)
BEGIN
  INSERT OR REPLACE INTO player_match_stats
  SELECT * FROM player_match_stats_source WHERE match_id = NEW.id;
END;
