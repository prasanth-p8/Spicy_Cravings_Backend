// One-time copy of the local spicycravings.db (menu, users, orders) into the
// Turso database named by TURSO_DATABASE_URL / TURSO_AUTH_TOKEN.
//
//   npm run db:copy-to-turso
//
// It stops if the Turso tables already have rows, so running it twice can't
// duplicate or overwrite anything. Pass --force to copy into non-empty tables
// anyway (rows whose key already exists are skipped, never replaced).
const {
  LOCAL_DB_PATH,
  openLocalFile,
  openTurso,
  prepareSchema,
} = require("../db");

const TABLES = ["user", "menu", "order_history", "address"];

const main = async () => {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url) {
    console.log("Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env first.");
    process.exit(1);
  }
  const force = process.argv.includes("--force");

  const local = openLocalFile(LOCAL_DB_PATH, { readOnly: true });
  const turso = openTurso(url, process.env.TURSO_AUTH_TOKEN);

  // the local file may predate the google_id / picture columns
  await prepareSchema(turso);

  for (const table of TABLES) {
    const { n } = await turso.get(`select count(*) as n from ${table}`);
    if (n > 0 && !force) {
      console.log(
        `Turso table "${table}" already has ${n} rows. Nothing copied.\n` +
          "Run with --force to add the missing rows anyway."
      );
      process.exit(1);
    }
  }

  for (const table of TABLES) {
    // an older local file may not have every table yet
    const exists = await local.get(
      `select name from sqlite_master where type = 'table' and name = ?`,
      [table]
    );
    if (!exists) {
      console.log(`${table}: not in the local file, skipped`);
      continue;
    }
    const rows = await local.all(`select * from ${table}`);
    if (rows.length === 0) {
      console.log(`${table}: nothing to copy`);
      continue;
    }
    const columns = Object.keys(rows[0]);
    const sql = `insert or ignore into ${table} (${columns.join(", ")})
                 values (${columns.map(() => "?").join(", ")})`;
    // one transaction per table: all rows go in, or none do
    await turso.batch(rows.map((row) => [sql, columns.map((c) => row[c])]));
    const { n } = await turso.get(`select count(*) as n from ${table}`);
    console.log(`${table}: copied ${rows.length} rows (Turso now has ${n})`);
  }

  local.close();
  turso.close();
  console.log("Done.");
};

main().catch((error) => {
  console.log(`Copy failed: ${error.message}`);
  process.exit(1);
});
