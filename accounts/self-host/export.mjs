import {DatabaseSync} from "node:sqlite";
import {closeSync, openSync, writeSync} from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: node export.mjs database.sqlite private-output.sql");
const db = new DatabaseSync(input, {readOnly:true, timeout:5000});
const file = openSync(output, "wx", 0o600);
const write = sql => writeSync(file, sql + ";\n");
const ident = name => '"' + name.replaceAll('"', '""') + '"';
const insertTable = '"__sorok_import_value"';
let rows = 0, largeValues = 0;

function literal(value) {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  const blob = typeof value !== "string", bytes = Buffer.from(value);
  if (bytes.length < 8000 && !blob && !value.includes("\0")) return "'" + value.replaceAll("'", "''") + "'";
  if (bytes.length < 8000 && blob) return "X'" + bytes.toString("hex") + "'";
  // D1 limits SQL statement size. Reconstruct large original values with bounded statements.
  const slot = ++largeValues;
  write(`INSERT INTO ${insertTable} VALUES (${slot},X'')`);
  for (let offset = 0; offset < bytes.length; offset += 32_000) {
    write(`UPDATE ${insertTable} SET bytes=CAST(bytes || X'${bytes.subarray(offset,offset+32_000).toString("hex")}' AS BLOB) WHERE id=${slot}`);
  }
  return `(SELECT CAST(bytes AS ${blob ? "BLOB" : "TEXT"}) FROM ${insertTable} WHERE id=${slot})`;
}

try {
  db.exec("BEGIN");
  const schema = db.prepare(`SELECT type,name,sql FROM sqlite_schema
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid`).all();
  const tables = schema.filter(entry => entry.type === "table");
  write("PRAGMA defer_foreign_keys = TRUE");
  for (const table of tables) write(table.sql);
  write(`CREATE TABLE ${insertTable} (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL)`);
  for (const table of tables) {
    for (const row of db.prepare("SELECT * FROM " + ident(table.name)).iterate()) {
      const before = largeValues;
      write(`INSERT INTO ${ident(table.name)} (${Object.keys(row).map(ident).join(",")}) VALUES (${Object.values(row).map(literal).join(",")})`);
      if (largeValues !== before) write(`DELETE FROM ${insertTable}`);
      rows++;
    }
  }
  write(`DROP TABLE ${insertTable}`);
  for (const entry of schema) if (entry.type !== "table") write(entry.sql);
  console.log({tables:tables.length, rows, largeValues});
} finally {
  closeSync(file);
  db.close();
}
