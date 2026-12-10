const pageSize = 20;

export async function personalMatchHistory(db, accountId, after) {
  let cursor;
  if (after !== null) {
    try { cursor = JSON.parse(after); } catch {}
    if (!Array.isArray(cursor) || cursor.length !== 3 || !Number.isSafeInteger(cursor[0]) || cursor[0] < 0
        || !["match", "correction"].includes(cursor[1]) || typeof cursor[2] !== "string" || !cursor[2]) {
      return Response.json({error:"Некорректная страница истории."}, {status:400});
    }
  }
  const {results} = await db.prepare(`SELECT p.source, p.result_id, p.seat, p.sort_at,
      g.names, g.played_at, g.played_on, g.winner, g.deltas
    FROM ranked_history_members AS p JOIN ranked_history_games AS g USING (source, result_id)
    WHERE p.account_id = ? ${cursor ? "AND (p.sort_at, p.source, p.result_id) < (?, ?, ?)" : ""}
    ORDER BY p.sort_at DESC, p.source DESC, p.result_id DESC LIMIT ?`)
    .bind(accountId, ...(cursor ?? []), pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const matches = page.map(row => {
    const names = JSON.parse(row.names), seat = row.seat;
    return {id:row.result_id, source:row.source, playedAt:row.played_at, playedOn:row.played_on,
      partner:names[(seat + 2) % 4], opponents:[names[(seat + 1) % 4], names[(seat + 3) % 4]],
      won:seat % 2 === row.winner, delta:JSON.parse(row.deltas)[seat]};
  });
  const last = page.at(-1);
  return {matches, next:results.length > pageSize ? JSON.stringify([last.sort_at, last.source, last.result_id]) : null};
}
