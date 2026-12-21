// Opens the database the routes use, with the same promise-style
// get / all / run API either way:
//   - Turso (hosted SQLite) when TURSO_DATABASE_URL is set. Use this on Render:
//     Render's free disk is wiped on every deploy, restart and sleep, so a
//     local file there loses new users and orders.
//   - the local spicycravings.db file otherwise (local development).
const path = require("path");

const LOCAL_DB_PATH = path.join(__dirname, "spicycravings.db");

// Tables the app needs. "if not exists" keeps this safe to run on every start.
const SCHEMA = [
  `create table if not exists user (
    username varchar(100) unique primary key,
    firstname varchar(100),
    lastname varchar(100),
    email varchar(100) unique,
    password varchar(100),
    gender varchar(50),
    google_id text,
    picture text
  )`,
  `create table if not exists menu (
    item_code integer not null primary key autoincrement,
    item_name varchar(100),
    category varchar(50),
    price int,
    food_label varchar(10),
    must_try varchar(10),
    img_url text
  )`,
  `create table if not exists order_history (
    order_id integer primary key autoincrement,
    username varchar(100),
    order_placed datetime default current_timestamp,
    items_in_cart int,
    total_amount int,
    cart text,
    location varchar(100),
    foreign key (username) references user (username) on delete cascade
  )`,
  // saved delivery addresses; is_selected marks the one orders go to
  `create table if not exists address (
    id integer primary key autoincrement,
    username varchar(100) not null,
    tag varchar(30) not null,
    address text not null,
    lat real,
    lng real,
    is_selected integer not null default 0,
    created_at datetime default current_timestamp,
    foreign key (username) references user (username) on delete cascade
  )`,
  `create index if not exists address_username on address(username)`,
  // the cart of each account, so it follows the user to other devices.
  // items: JSON list of { id, quantity }; dish details come from the menu
  `create table if not exists saved_cart (
    username varchar(100) primary key,
    items text not null,
    updated_at integer not null,
    foreign key (username) references user (username) on delete cascade
  )`,
  // one-time codes for "forgot password"; only a hash of the code is kept
  `create table if not exists password_reset (
    username varchar(100) primary key,
    code_hash text not null,
    expires_at integer not null,
    attempts integer not null default 0,
    foreign key (username) references user (username) on delete cascade
  )`,
];

const toParams = (params = []) =>
  params.map((p) => (p === undefined ? null : p));

// Turso over HTTPS. The "http" entry is plain JavaScript, so nothing native
// has to be compiled or downloaded on the host.
const openTurso = (url, authToken) => {
  const { createClient } = require("@libsql/client/http");
  const client = createClient({ url, authToken });
  // libsql rows are array-like; the routes expect plain objects
  const toObjects = (result) =>
    result.rows.map((row) =>
      Object.fromEntries(result.columns.map((name, i) => [name, row[i]]))
    );
  const execute = (sql, params) =>
    client.execute({ sql, args: toParams(params) });
  return {
    kind: "turso",
    get: async (sql, params) => toObjects(await execute(sql, params))[0],
    all: async (sql, params) => toObjects(await execute(sql, params)),
    run: async (sql, params) => {
      const result = await execute(sql, params);
      return {
        lastID:
          result.lastInsertRowid === undefined
            ? undefined
            : Number(result.lastInsertRowid),
        changes: result.rowsAffected,
      };
    },
    // several statements in one transaction (used by the copy script)
    batch: (statements) =>
      client.batch(
        statements.map(([sql, params]) => ({ sql, args: toParams(params) })),
        "write"
      ),
    close: () => client.close(),
  };
};

// Node's built-in SQLite on a local file.
const openLocalFile = (filename, options = {}) => {
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(filename, options);
  return {
    kind: "file",
    get: async (sql, params) => database.prepare(sql).get(...toParams(params)),
    all: async (sql, params) => database.prepare(sql).all(...toParams(params)),
    run: async (sql, params) => {
      const result = database.prepare(sql).run(...toParams(params));
      return {
        lastID: Number(result.lastInsertRowid),
        changes: Number(result.changes),
      };
    },
    // several statements in one transaction, like Turso's batch
    batch: async (statements) => {
      database.exec("begin");
      try {
        for (const [sql, params] of statements) {
          database.prepare(sql).run(...toParams(params));
        }
        database.exec("commit");
      } catch (error) {
        database.exec("rollback");
        throw error;
      }
    },
    close: () => database.close(),
  };
};

const openDatabase = () => {
  const url = process.env.TURSO_DATABASE_URL;
  if (url) {
    return openTurso(url, process.env.TURSO_AUTH_TOKEN);
  }
  return openLocalFile(LOCAL_DB_PATH);
};

// Creates missing tables, then adds columns newer code needs to databases
// created before it.
const prepareSchema = async (db) => {
  for (const statement of SCHEMA) {
    await db.run(statement);
  }
  const userColumns = await db.all(`pragma table_info(user)`);
  if (!userColumns.some((column) => column.name === "google_id")) {
    await db.run(`alter table user add column google_id text`);
  }
  await db.run(
    `create unique index if not exists user_google_id on user(google_id)`
  );
  if (!userColumns.some((column) => column.name === "picture")) {
    await db.run(`alter table user add column picture text`);
  }
  // coupon details on orders; total_amount stays what the customer paid
  const orderColumns = await db.all(`pragma table_info(order_history)`);
  const orderColumnsToAdd = [
    ["item_total", "int"],
    ["coupon_code", "varchar(30)"],
    ["discount", "int not null default 0"],
    ["handling_fee", "int not null default 0"],
    ["delivery_fee", "int not null default 0"],
  ];
  for (const [name, type] of orderColumnsToAdd) {
    if (!orderColumns.some((column) => column.name === name)) {
      await db.run(`alter table order_history add column ${name} ${type}`);
    }
  }
};

module.exports = {
  LOCAL_DB_PATH,
  SCHEMA,
  openDatabase,
  openLocalFile,
  openTurso,
  prepareSchema,
};
