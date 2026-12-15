// Writes a consistent copy of the SQLite database to stdout.
// VACUUM INTO is safe while the app is running. Used by scripts/backup.sh.
import { DatabaseSync } from "node:sqlite";
import { createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";

const dataDir = process.env.DATA_DIR ?? "/data";
const snap = `/tmp/snapshot-${process.pid}.db`;

const src = new DatabaseSync(`${dataDir}/agent.db`);
src.exec(`VACUUM INTO '${snap}'`);
src.close();

const copy = new DatabaseSync(snap);
const check = copy.prepare("PRAGMA integrity_check").get();
copy.close();
if (check.integrity_check !== "ok") {
  await unlink(snap);
  console.error("snapshot failed integrity_check");
  process.exit(1);
}

await new Promise((resolve, reject) => {
  const s = createReadStream(snap);
  s.on("error", reject);
  s.on("end", resolve);
  s.pipe(process.stdout, { end: false });
});
await unlink(snap);
