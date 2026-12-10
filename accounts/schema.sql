CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  login_key TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  avatar TEXT,
  rating INTEGER NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS account_ranking ON accounts (rating DESC, wins DESC, login_key);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS session_expiry ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS room_tickets (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  room TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ticket_expiry ON room_tickets (expires_at);

CREATE TABLE IF NOT EXISTS ranked_matches (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  host_seat INTEGER NOT NULL,
  roster TEXT NOT NULL,
  names TEXT NOT NULL,
  game TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  collect_at INTEGER NOT NULL DEFAULT 0,
  winner INTEGER CHECK (winner IN (0, 1))
);

CREATE TABLE IF NOT EXISTS public_tables (
  room TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  host TEXT NOT NULL,
  seated INTEGER NOT NULL,
  phase TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS active_tables ON public_tables (updated_at DESC);

CREATE TABLE IF NOT EXISTS server_rooms (
  room TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  seated INTEGER NOT NULL,
  phase TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS active_server_rooms ON server_rooms (updated_at DESC);

CREATE TABLE IF NOT EXISTS account_stickers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES accounts(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  digest TEXT NOT NULL,
  image TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, digest)
);

CREATE INDEX IF NOT EXISTS stickers_by_owner ON account_stickers (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sticker_chunks (
  sticker_id TEXT NOT NULL REFERENCES account_stickers(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (sticker_id, part)
);

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES accounts(id),
  title TEXT NOT NULL,
  phase TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS tournament_list ON tournaments (created_at DESC);

CREATE TABLE IF NOT EXISTS tournament_awards (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  place INTEGER NOT NULL CHECK (place BETWEEN 1 AND 4),
  points INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, account_id)
);

CREATE TABLE IF NOT EXISTS server_room_checkpoints (
  room TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  seated INTEGER NOT NULL,
  phase TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS room_checkpoint_expiry ON server_room_checkpoints (updated_at);

CREATE TABLE IF NOT EXISTS ranked_match_checkpoints (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  host_seat INTEGER NOT NULL,
  roster TEXT NOT NULL,
  names TEXT NOT NULL,
  game TEXT NOT NULL,
  version INTEGER NOT NULL,
  collect_at INTEGER NOT NULL,
  winner INTEGER,
  saved_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS match_checkpoint_expiry ON ranked_match_checkpoints (saved_at);

CREATE TRIGGER IF NOT EXISTS checkpoint_room_insert
AFTER INSERT ON server_rooms WHEN NEW.phase <> 'lobby'
BEGIN
  INSERT OR REPLACE INTO server_room_checkpoints
  VALUES (NEW.room, NEW.host, NEW.seated, NEW.phase, NEW.updated_at, NEW.version, NEW.state);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_room_update
AFTER UPDATE ON server_rooms
WHEN NEW.phase <> 'lobby' AND (
  NEW.phase <> OLD.phase
  OR json_extract(NEW.state, '$.revision') IS NOT json_extract(OLD.state, '$.revision')
  OR json_extract(NEW.state, '$.seats') IS NOT json_extract(OLD.state, '$.seats')
  OR json_extract(NEW.state, '$.bots') IS NOT json_extract(OLD.state, '$.bots')
  OR NOT EXISTS (
    SELECT 1 FROM server_room_checkpoints WHERE room = NEW.room AND updated_at > NEW.updated_at - 300000
  )
)
BEGIN
  INSERT OR REPLACE INTO server_room_checkpoints
  VALUES (NEW.room, NEW.host, NEW.seated, NEW.phase, NEW.updated_at, NEW.version, NEW.state);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_room_lobby
AFTER UPDATE OF phase ON server_rooms
WHEN NEW.phase = 'lobby' AND OLD.phase <> 'lobby'
BEGIN
  DELETE FROM server_room_checkpoints WHERE room = NEW.room;
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_match_insert
AFTER INSERT ON ranked_matches
BEGIN
  INSERT OR REPLACE INTO ranked_match_checkpoints
  VALUES (NEW.id, NEW.room, NEW.host_seat, NEW.roster, NEW.names, NEW.game,
    NEW.version, NEW.collect_at, NEW.winner, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;

CREATE TRIGGER IF NOT EXISTS checkpoint_match_update
AFTER UPDATE ON ranked_matches
BEGIN
  INSERT OR REPLACE INTO ranked_match_checkpoints
  VALUES (NEW.id, NEW.room, NEW.host_seat, NEW.roster, NEW.names, NEW.game,
    NEW.version, NEW.collect_at, NEW.winner, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;

INSERT OR IGNORE INTO server_room_checkpoints
SELECT room, host, seated, phase, updated_at, version, state FROM server_rooms WHERE phase <> 'lobby';

INSERT OR IGNORE INTO ranked_match_checkpoints
SELECT id, room, host_seat, roster, names, game, version, collect_at, winner,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM ranked_matches WHERE winner IS NULL;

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

CREATE TABLE IF NOT EXISTS rating_results (
  source TEXT NOT NULL CHECK (source IN ('match', 'correction')),
  result_id TEXT NOT NULL,
  roster TEXT NOT NULL CHECK (json_array_length(roster) = 4),
  winner INTEGER NOT NULL CHECK (winner IN (0, 1)),
  points INTEGER CHECK (points >= 1),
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

CREATE TABLE IF NOT EXISTS table_push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  member_key TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  native INTEGER NOT NULL DEFAULT 0 CHECK (native IN (0, 1))
);
CREATE INDEX IF NOT EXISTS table_push_room ON table_push_subscriptions(room, owner_key, member_key);

-- A restorable room keeps its subscriptions while its live row is missing.
CREATE TRIGGER IF NOT EXISTS clear_closed_table_push AFTER DELETE ON server_rooms
WHEN NOT EXISTS (SELECT 1 FROM server_room_checkpoints WHERE room=OLD.room)
BEGIN
  DELETE FROM table_push_subscriptions WHERE room=OLD.room;
END;
CREATE TRIGGER IF NOT EXISTS clear_expired_table_push AFTER DELETE ON server_room_checkpoints
WHEN NOT EXISTS (SELECT 1 FROM server_rooms WHERE room=OLD.room)
BEGIN
  DELETE FROM table_push_subscriptions WHERE room=OLD.room;
END;
