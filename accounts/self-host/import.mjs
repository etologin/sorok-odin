import {importDatabase} from "./database.mjs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: node import.mjs export.sql new-database.sqlite");
console.log(importDatabase(input, output));
