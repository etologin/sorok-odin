import {DatabaseSync} from "node:sqlite";
import {existsSync, readFileSync} from "node:fs";

export function importDatabase(input, output) {
  if (existsSync(output)) throw new Error("Database already exists. Create a new copy for the import.");
  const sql = readFileSync(input, "utf8");
  const database = new DatabaseSync(output, {enableForeignKeyConstraints:false});
  try {
    database.exec(sql);
    if (database.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
        database.prepare("PRAGMA foreign_key_check").get()) throw new Error("SQLite validation failed.");
    return database.prepare(`SELECT COUNT(*) AS accounts, COALESCE(SUM(wins),0) AS wins, COALESCE(SUM(losses),0) AS losses,
      (SELECT COUNT(*) FROM ranked_matches) AS ranked_matches,
      (SELECT COUNT(*) FROM server_room_checkpoints) AS room_checkpoints,
      (SELECT COUNT(*) FROM ranked_match_checkpoints) AS match_checkpoints
      FROM accounts`).get();
  } finally {
    database.close();
  }
}

export function openDatabase(path) {
  if (!path || !existsSync(path)) throw new Error("SOROK_DB must point to the imported database.");
  const database = new DatabaseSync(path, {timeout:5000});
  database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  database.prepare("SELECT rating FROM accounts LIMIT 1").get();
  return {
    database,
    prepare(sql) {
      const statement = database.prepare(sql);
      function bind(...args) {
        return {
          first: () => statement.get(...args) ?? null,
          all: () => ({results:statement.all(...args)}),
          run: () => ({meta:statement.run(...args)})
        };
      }
      return {...bind(), bind};
    },
    batch(statements) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(statement => statement.run());
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    }
  };
}
