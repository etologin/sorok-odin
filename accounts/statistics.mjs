const rules = {minimumRounds:8, minimumTrumpRounds:3, ratGap:1, sniperGap:0.3};
const compareBid = (a, b) => b.bid_total * a.rounds - a.bid_total * b.rounds;
const average = (total, rounds) => rounds ? total / rounds : null;

export async function playerStatistics(db) {
  const {results} = await db.prepare(`SELECT a.login, coalesce(a.display_name, a.login) AS name,
    sum(s.rounds) AS rounds, sum(s.bid_total) AS bid_total, sum(s.trick_total) AS trick_total,
    sum(s.met_bid) AS met_bid, sum(s.own_rounds) AS own_rounds, sum(s.own_bid_total) AS own_bid_total,
    sum(s.other_rounds) AS other_rounds, sum(s.other_bid_total) AS other_bid_total
    FROM player_match_stats AS s JOIN accounts AS a ON a.id = s.account_id
    GROUP BY s.account_id ORDER BY name COLLATE NOCASE, a.login_key`).all();
  const leaders = results.filter(player => player.rounds >= rules.minimumRounds).sort(compareBid);
  const top = leaders.length > 1 && compareBid(leaders[0], leaders[1]) < 0 ? leaders[0] : null;
  return {rules, players:results.map(player => {
    const {login, name, rounds, bid_total, trick_total, met_bid, own_rounds, own_bid_total,
      other_rounds, other_bid_total} = player;
    const titles = [];
    if (rounds >= rules.minimumRounds) {
      if (trick_total - bid_total >= rounds * rules.ratGap) titles.push("rat");
      const gap = other_bid_total * own_rounds - own_bid_total * other_rounds;
      if (own_rounds >= rules.minimumTrumpRounds && other_rounds >= rules.minimumTrumpRounds &&
          gap * 10 >= own_rounds * other_rounds * (rules.sniperGap * 10)) titles.push("sniper");
      if (player === top) titles.push("curry");
    }
    return {login, name, rounds, titles, bid:average(bid_total, rounds), tricks:average(trick_total, rounds),
      metBid:average(met_bid, rounds), ownRounds:own_rounds, otherRounds:other_rounds,
      ownBid:average(own_bid_total, own_rounds), otherBid:average(other_bid_total, other_rounds)};
  })};
}
