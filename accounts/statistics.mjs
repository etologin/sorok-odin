const rules = {minimumRounds:8, minimumTrumpRounds:3, percentGames:10, ratGap:1, sniperGap:0.3};
const compareRate = (numerator, denominator) => (a, b) => b[numerator] * a[denominator] - a[numerator] * b[denominator];
const compareTotal = key => (a, b) => b[key] - a[key];
const average = (total, rounds) => rounds ? total / rounds : null;
function uniqueLeader(players, compare) {
  players.sort(compare);
  return players.length > 1 && compare(players[0], players[1]) < 0 ? players[0] : null;
}

async function rankedPairStatistics(db) {
  const {results} = await db.prepare(`WITH teams(side) AS (VALUES (0), (1)), partners AS (
    SELECT json_extract(r.roster, '$[' || t.side || ']') AS seat,
      json_extract(r.roster, '$[' || (t.side + 2) || ']') AS partner, r.winner = t.side AS won
    FROM rating_results AS r CROSS JOIN teams AS t WHERE r.points IS NOT NULL
  ), totals AS (
    SELECT min(seat, partner) AS first_id, max(seat, partner) AS second_id, count(*) AS games, sum(won) AS wins
    FROM partners GROUP BY first_id, second_id
  )
  SELECT a.login AS first_login, coalesce(a.display_name, a.login) AS first_name,
    b.login AS second_login, coalesce(b.display_name, b.login) AS second_name, t.games, t.wins
  FROM totals AS t JOIN accounts AS a ON a.id = t.first_id JOIN accounts AS b ON b.id = t.second_id
  ORDER BY t.games DESC, t.wins DESC, first_name COLLATE NOCASE, second_name COLLATE NOCASE, a.login_key, b.login_key`).all();
  return results.map(row => ({
    players:[{login:row.first_login, name:row.first_name}, {login:row.second_login, name:row.second_name}],
    games:row.games, wins:row.wins, losses:row.games - row.wins, winRate:row.wins / row.games
  }));
}

export async function playerStatistics(db) {
  const {results} = await db.prepare(`WITH settled_games AS (
    SELECT receipt.result_id AS id, receipt.roster, recorded.rounds,
      CASE WHEN m.winner = receipt.winner THEN m.game WHEN cp.winner = receipt.winner THEN cp.game END AS final_game,
      m.id IS NULL AND cp.id IS NULL AS archived
    FROM rating_results AS receipt JOIN (
      SELECT match_id, count(*) AS rounds FROM ranked_round_cuts GROUP BY match_id
    ) AS recorded ON recorded.match_id = receipt.result_id
    LEFT JOIN ranked_matches AS m ON m.id = receipt.result_id
    LEFT JOIN ranked_match_checkpoints AS cp ON cp.id = receipt.result_id AND m.winner IS NOT receipt.winner
    WHERE receipt.source = 'match' AND receipt.points IS NOT NULL
  ), full_games AS MATERIALIZED (
    SELECT g.id, g.roster FROM settled_games AS g
    WHERE CASE WHEN g.final_game IS NOT NULL THEN
      -- Unplayed redeals skip deal numbers. Compare the actual set of scored hands.
      g.rounds = json_array_length(g.final_game, '$.history') AND g.rounds = (
        SELECT count(DISTINCT tracked.round_number) FROM json_each(g.final_game, '$.history') AS hand
        JOIN ranked_round_cuts AS tracked ON tracked.match_id = g.id
          AND tracked.round_number = json_extract(hand.value, '$.number')
        WHERE json_type(hand.value, '$.number') = 'integer'
      )
    WHEN g.archived THEN
      -- Both archives derive from the same append-only history; cut rows are unique per scored hand.
      4 = (SELECT count(*) FROM player_match_stats AS summary JOIN json_each(g.roster) AS seat ON seat.value = summary.account_id
        WHERE summary.match_id = g.id AND summary.rounds = g.rounds)
    END
  ), cut_samples AS (
    SELECT member.value AS account_id, r.match_id, full_games.id AS title_game,
      json_extract(r.cuts, '$[' || member.key || ']') AS cuts,
      json_extract(r.chances, '$[' || member.key || ']') AS chances
    FROM ranked_round_cuts AS r LEFT JOIN ranked_matches AS m ON m.id = r.match_id
    LEFT JOIN ranked_match_checkpoints AS cp ON m.id IS NULL AND cp.id = r.match_id
    LEFT JOIN rating_results AS receipt ON m.id IS NULL AND cp.id IS NULL
      AND receipt.source = 'match' AND receipt.result_id = r.match_id
    LEFT JOIN full_games ON full_games.id = r.match_id
    CROSS JOIN json_each(coalesce(full_games.roster, m.roster, cp.roster, receipt.roster)) AS member
  ), cut_totals AS (
    SELECT account_id, count(*) AS cut_rounds, count(DISTINCT match_id) AS cut_games,
      sum(cuts) AS cuts, sum(chances) AS cut_chances, count(DISTINCT title_game) AS title_cut_games,
      sum(cuts) FILTER (WHERE title_game IS NOT NULL) AS title_cuts,
      sum(chances) FILTER (WHERE title_game IS NOT NULL) AS title_cut_chances
    FROM cut_samples GROUP BY account_id
  ), ordered_bids AS (
    SELECT account_id, bid, row_number() OVER (PARTITION BY bid ORDER BY achieved_at, rowid) AS sequence
    FROM ranked_bid_achievements
  ), bid_totals AS (
    SELECT account_id, count(*) AS high_bids,
      max(bid = 11 AND sequence = 1) AS first11, max(bid = 12 AND sequence = 1) AS first12,
      max(bid = 13 AND sequence = 1) AS first13
    FROM ordered_bids GROUP BY account_id
  )
  SELECT a.login, coalesce(a.display_name, a.login) AS name,
    a.wins, a.losses, a.wins + a.losses AS games,
    coalesce(sum(s.rounds), 0) AS rounds, coalesce(sum(s.bid_total), 0) AS bid_total,
    coalesce(sum(s.trick_total), 0) AS trick_total, coalesce(sum(s.met_bid), 0) AS met_bid,
    coalesce(sum(s.own_rounds), 0) AS own_rounds, coalesce(sum(s.own_bid_total), 0) AS own_bid_total,
    coalesce(sum(s.other_rounds), 0) AS other_rounds, coalesce(sum(s.other_bid_total), 0) AS other_bid_total,
    sum(CASE WHEN m.room GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]' THEN s.rounds ELSE 0 END) AS ranked_rounds,
    coalesce(c.cut_rounds, 0) AS cut_rounds, coalesce(c.cut_games, 0) AS cut_games,
    coalesce(c.cuts, 0) AS cuts, coalesce(c.cut_chances, 0) AS cut_chances,
    coalesce(c.title_cut_games, 0) AS title_cut_games, coalesce(c.title_cuts, 0) AS title_cuts,
    coalesce(c.title_cut_chances, 0) AS title_cut_chances,
    coalesce(b.high_bids, 0) AS high_bids, b.first11, b.first12, b.first13
    FROM accounts AS a LEFT JOIN player_match_stats AS s ON s.account_id = a.id
    LEFT JOIN ranked_matches AS m ON m.id = s.match_id
    LEFT JOIN cut_totals AS c ON c.account_id = a.id
    LEFT JOIN bid_totals AS b ON b.account_id = a.id
    WHERE a.wins + a.losses > 0 OR s.match_id IS NOT NULL OR c.account_id IS NOT NULL
    GROUP BY a.id ORDER BY name COLLATE NOCASE, a.login_key`).all();
  const eligible = results.filter(player => player.games >= rules.percentGames);
  const rateLeader = (field, total) => uniqueLeader(eligible.filter(player => player[total] > 0), compareRate(field, total));
  const countLeader = key => uniqueLeader(results.filter(player => player[key] >= 0), compareTotal(key));
  const topBid = uniqueLeader(results.filter(player => player.rounds >= rules.minimumRounds), compareRate("bid_total", "rounds"));
  const cutCandidates = results.filter(player => player.title_cut_games >= rules.percentGames && player.title_cut_chances > 0);
  const leaders = {
    cuts: cutCandidates.length === 1 ? cutCandidates[0] : uniqueLeader(cutCandidates, compareRate("title_cuts", "title_cut_chances")),
    champion: rateLeader("wins", "games"), loser: rateLeader("losses", "games"),
    jeweler: rateLeader("met_bid", "rounds"), gambler: countLeader("high_bids"), veteran: countLeader("ranked_rounds")
  };
  return {rules, pairs:await rankedPairStatistics(db), players:results.map(player => {
    const {login, name, rounds, bid_total, trick_total, met_bid, own_rounds, own_bid_total,
      other_rounds, other_bid_total, cuts, cut_rounds, cut_games, cut_chances, games, wins, losses, high_bids, ranked_rounds} = player;
    const titles = [];
    if (rounds >= rules.minimumRounds) {
      if (trick_total - bid_total >= rounds * rules.ratGap) titles.push("rat");
      const gap = other_bid_total * own_rounds - own_bid_total * other_rounds;
      if (own_rounds >= rules.minimumTrumpRounds && other_rounds >= rules.minimumTrumpRounds &&
          gap * 10 >= own_rounds * other_rounds * (rules.sniperGap * 10)) titles.push("sniper");
      if (player === topBid) titles.push("curry");
    }
    for (const [title, owner] of Object.entries(leaders)) if (player === owner) titles.push(title);
    for (const bid of [11,12,13]) if (player[`first${bid}`]) titles.push(`first${bid}`);
    return {login, name, rounds, titles, bid:average(bid_total, rounds), tricks:average(trick_total, rounds),
      metBid:average(met_bid, rounds), ownRounds:own_rounds, otherRounds:other_rounds,
      ownBid:average(own_bid_total, own_rounds), otherBid:average(other_bid_total, other_rounds),
      cuts, cutRounds:cut_rounds, cutGames:cut_games, cutChances:cut_chances, cutRate:average(cuts, cut_chances),
      titleCutGames:player.title_cut_games, titleCuts:player.title_cuts, titleCutChances:player.title_cut_chances,
      titleCutRate:average(player.title_cuts, player.title_cut_chances),
      games, winRate:average(wins, games), lossRate:average(losses, games), highBids:high_bids, rankedRounds:ranked_rounds};
  })};
}
