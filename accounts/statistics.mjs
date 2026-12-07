const rules = {minimumRounds:8, minimumTrumpRounds:3, ratGap:1, sniperGap:0.3};
const compareBid = (a, b) => b.bid_total * a.rounds - a.bid_total * b.rounds;
const compareCuts = (a, b) => b.cuts * a.cut_chances - a.cuts * b.cut_chances;
const average = (total, rounds) => rounds ? total / rounds : null;
function uniqueLeader(players, compare) {
  players.sort(compare);
  return players.length > 1 && compare(players[0], players[1]) < 0 ? players[0] : null;
}

export async function playerStatistics(db) {
  const {results} = await db.prepare(`WITH cut_totals AS (
    SELECT member.value AS account_id, count(*) AS cut_rounds,
      sum(json_extract(r.cuts, '$[' || member.key || ']')) AS cuts,
      sum(json_extract(r.chances, '$[' || member.key || ']')) AS cut_chances
    FROM ranked_round_cuts AS r JOIN ranked_matches AS m ON m.id = r.match_id
    CROSS JOIN json_each(m.roster) AS member GROUP BY member.value
  )
  SELECT a.login, coalesce(a.display_name, a.login) AS name,
    sum(s.rounds) AS rounds, sum(s.bid_total) AS bid_total, sum(s.trick_total) AS trick_total,
    sum(s.met_bid) AS met_bid, sum(s.own_rounds) AS own_rounds, sum(s.own_bid_total) AS own_bid_total,
    sum(s.other_rounds) AS other_rounds, sum(s.other_bid_total) AS other_bid_total,
    coalesce(c.cut_rounds, 0) AS cut_rounds, coalesce(c.cuts, 0) AS cuts, coalesce(c.cut_chances, 0) AS cut_chances
    FROM player_match_stats AS s JOIN accounts AS a ON a.id = s.account_id
    LEFT JOIN cut_totals AS c ON c.account_id = s.account_id
    GROUP BY s.account_id ORDER BY name COLLATE NOCASE, a.login_key`).all();
  const topBid = uniqueLeader(results.filter(player => player.rounds >= rules.minimumRounds), compareBid);
  const topCuts = uniqueLeader(results.filter(player => player.cut_rounds >= rules.minimumRounds && player.cut_chances > 0), compareCuts);
  return {rules, players:results.map(player => {
    const {login, name, rounds, bid_total, trick_total, met_bid, own_rounds, own_bid_total,
      other_rounds, other_bid_total, cuts, cut_rounds, cut_chances} = player;
    const titles = [];
    if (rounds >= rules.minimumRounds) {
      if (trick_total - bid_total >= rounds * rules.ratGap) titles.push("rat");
      const gap = other_bid_total * own_rounds - own_bid_total * other_rounds;
      if (own_rounds >= rules.minimumTrumpRounds && other_rounds >= rules.minimumTrumpRounds &&
          gap * 10 >= own_rounds * other_rounds * (rules.sniperGap * 10)) titles.push("sniper");
      if (player === topBid) titles.push("curry");
    }
    if (player === topCuts) titles.push("cuts");
    return {login, name, rounds, titles, bid:average(bid_total, rounds), tricks:average(trick_total, rounds),
      metBid:average(met_bid, rounds), ownRounds:own_rounds, otherRounds:other_rounds,
      ownBid:average(own_bid_total, own_rounds), otherBid:average(other_bid_total, other_rounds),
      cuts, cutRounds:cut_rounds, cutChances:cut_chances, cutRate:average(cuts, cut_chances)};
  })};
}
