const express = require("express");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.log("JWT_SECRET environment variable is not set");
  process.exit(1);
}

// OAuth client ID from Google Cloud. It is public (it is also in the frontend),
// so a default is fine; set GOOGLE_CLIENT_ID to use a different one.
const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID ||
  "901976890381-lnqoki569afmou8e7mtrut4on71mnkcf.apps.googleusercontent.com";
const googleClient = new OAuth2Client();

const app = express();
app.use(cors());
app.use(express.json());

const dbPath = path.join(__dirname, "spicycravings.db");

let db = null;

// Node's built-in SQLite, wrapped in the promise-style get/all/run API the
// routes use. Avoids compiled packages that fail to load on the host.
const openDatabase = (filename) => {
  const database = new DatabaseSync(filename);
  const toParams = (params = []) => params.map((p) => (p === undefined ? null : p));
  return {
    get: async (sql, params) => database.prepare(sql).get(...toParams(params)),
    all: async (sql, params) => database.prepare(sql).all(...toParams(params)),
    run: async (sql, params) => {
      const result = database.prepare(sql).run(...toParams(params));
      return { lastID: Number(result.lastInsertRowid), changes: Number(result.changes) };
    },
  };
};

// Adds columns newer code needs to databases created before it.
const migrateDatabase = async () => {
  const userColumns = await db.all(`pragma table_info(user)`);
  if (!userColumns.some((column) => column.name === "google_id")) {
    await db.run(`alter table user add column google_id text`);
    await db.run(
      `create unique index if not exists user_google_id on user(google_id)`
    );
  }
  if (!userColumns.some((column) => column.name === "picture")) {
    await db.run(`alter table user add column picture text`);
  }
};

const initializeDBAndServer = async () => {
  try {
    db = openDatabase(dbPath);
    await migrateDatabase();
    const port = process.env.PORT || 3000;
    app.listen(port, () => {
      console.log(`Server Running at http://localhost:${port}/`);
    });
  } catch (e) {
    console.log(`DB error message: ${e.message}`);
    process.exit(1);
  }
};

//initializing Database and Server function call
initializeDBAndServer();

//register user api
app.post("/register", async (req, res) => {
  const { username, firstname, lastname, email, password, gender } = req.body;
  const selectUserQuery = `select * from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  if (dbUser === undefined) {
    const hashedPassword = await bcrypt.hash(password, 10);
    const createUserQuery = `insert into 
    user(username, firstname, lastname, password, email, gender)
    values (?, ?, ?, ?, ?, ?)`;
    const dbResponse = await db.run(createUserQuery, [
      username,
      firstname,
      lastname,
      hashedPassword,
      email,
      gender,
    ]);
    res.send(`last created id: ${dbResponse.lastID}`);
  } else {
    res.status(400);
    res.send("user already exits! Try with new one...");
  }
});

//login user api
app.post("/login", async (req, res) => {
  const { username, password } = req.body;
  const selectUserQuery = `select * from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  if (dbUser !== undefined) {
    const isPasswordMatched = await bcrypt.compare(password, dbUser.password);
    if (isPasswordMatched) {
      const payload = {
        username: username,
      };
      const jwtToken = jwt.sign(payload, JWT_SECRET);
      res.send({ jwtToken });
    } else {
      res.status(400);
      res.send("Invalid password");
    }
  } else {
    res.status(400);
    res.send("Invalid username");
  }
});

// Turns "Jane.Doe+food@gmail.com" into a free username such as "janedoe" or "janedoe2".
const createUniqueUsername = async (email) => {
  const base =
    email
      .split("@")[0]
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "")
      .slice(0, 30) || "user";
  let candidate = base;
  for (let suffix = 2; ; suffix += 1) {
    const taken = await db.get(`select 1 from user where username = ?`, [
      candidate,
    ]);
    if (!taken) return candidate;
    candidate = `${base}${suffix}`;
  }
};

//google sign-in api: logs in, or registers on first use
app.post("/auth/google", async (req, res) => {
  const { credential } = req.body;
  if (typeof credential !== "string" || credential === "") {
    res.status(400);
    res.send("Google credential missing");
    return;
  }

  // Never trust the token as sent: Google must have signed it, for this app.
  let googleUser;
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID,
    });
    googleUser = ticket.getPayload();
  } catch (e) {
    res.status(401);
    res.send("Google sign-in could not be verified. Please try again.");
    return;
  }

  const { sub, email, email_verified, given_name, family_name, name } =
    googleUser;
  // Profile photo address; only keep Google's own https image links.
  const picture =
    typeof googleUser.picture === "string" &&
    googleUser.picture.startsWith("https://")
      ? googleUser.picture
      : null;
  if (!email || !email_verified) {
    res.status(401);
    res.send("Your Google account email is not verified");
    return;
  }

  try {
    let dbUser = await db.get(`select username from user where google_id = ?`, [
      sub,
    ]);

    if (dbUser !== undefined) {
      // Keep the photo current if they changed it on Google.
      await db.run(`update user set picture = ? where username = ?`, [
        picture,
        dbUser.username,
      ]);
    } else {
      // Same verified email already registered with a password: link them.
      dbUser = await db.get(
        `select username, google_id from user where lower(email) = lower(?)`,
        [email]
      );
      if (dbUser !== undefined) {
        if (dbUser.google_id && dbUser.google_id !== sub) {
          res.status(409);
          res.send("This email is linked to a different Google account");
          return;
        }
        await db.run(
          `update user set google_id = ?, picture = ? where username = ?`,
          [sub, picture, dbUser.username]
        );
      } else {
        // First visit: create the account. Its password is random and never
        // shown, so this account can only sign in through Google.
        const username = await createUniqueUsername(email);
        const unusablePassword = await bcrypt.hash(
          crypto.randomBytes(32).toString("hex"),
          10
        );
        await db.run(
          `insert into user(username, firstname, lastname, password, email, gender, google_id, picture)
          values (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            username,
            given_name || name || username,
            family_name || "",
            unusablePassword,
            email,
            null,
            sub,
            picture,
          ]
        );
        dbUser = { username };
      }
    }

    const jwtToken = jwt.sign({ username: dbUser.username }, JWT_SECRET);
    res.send({ jwtToken });
  } catch (e) {
    console.log(`Google sign-in error: ${e.message}`);
    res.status(500);
    res.send("Could not sign in with Google. Please try again.");
  }
});

// authentication middleware function
const authenticationToken = (req, res, next) => {
  let jwtToken;
  const authHeader = req.headers["authorization"];

  if (authHeader !== undefined) {
    jwtToken = authHeader.split(" ")[1];
  }

  if (jwtToken !== undefined) {
    jwt.verify(jwtToken, JWT_SECRET, async (error, payload) => {
      if (error) {
        res.status(401);
        res.send("Invalid JWT Token");
      } else {
        req.username = payload.username;
        next();
      }
    });
  } else {
    res.status(401);
    res.send("Invalid JWT Token");
  }
};

//home page api
app.get("/", authenticationToken, async (req, res) => {
  const { username } = req;
  const selectUserQuery = `select username, gender, picture from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  res.send(dbUser);
});

const MENU_SORT_COLUMNS = [
  "item_code",
  "item_name",
  "category",
  "price",
  "food_label",
  "must_try",
];

//menu page api
app.get("/menu", authenticationToken, async (req, res) => {
  const {
    search_item = "",
    food_category = "",
    label = "",
    order_by = "price",
    order = "ASC",
  } = req.query;

  // column and direction cannot be bound as parameters, so only allow known values
  const sortColumn = MENU_SORT_COLUMNS.includes(order_by) ? order_by : "price";
  const sortOrder = String(order).toUpperCase() === "DESC" ? "DESC" : "ASC";

  const selectUserQuery = `select * from menu  
                          WHERE item_name LIKE ?
                          AND (? = '' OR category = ?)
                          AND (? = '' OR food_label = ?)
                          ORDER BY ${sortColumn} ${sortOrder}`;
  const dbUser = await db.all(selectUserQuery, [
    `%${search_item}%`,
    food_category,
    food_category,
    label,
    label,
  ]);
  res.send(dbUser);
});

//profile page api
app.get("/profile", authenticationToken, async (req, res) => {
  const { username } = req;
  const selectUserQuery = `select username, firstname, lastname, email, gender, picture from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  res.send(dbUser);
});

//place order api
app.post("/cart", authenticationToken, async (req, res) => {
  const { username } = req;
  const { items, total_price_amount, cart_items, customer_location } = req.body;

  if (!Array.isArray(cart_items) || cart_items.length === 0) {
    res.status(400);
    res.send("Cart is empty");
    return;
  }

  const order_placed_dt = new Date().toISOString();

  const placeOrderQuery = `INSERT INTO order_history
                          (username, items_in_cart, total_amount, cart, location, order_placed) 
                            VALUES(?,?,?,?,?,?)`;

  try {
    const dbResponse = await db.run(placeOrderQuery, [
      username,
      items,
      total_price_amount,
      JSON.stringify(cart_items),
      customer_location,
      order_placed_dt,
    ]);
    res.send({
      order_id: dbResponse.lastID,
      message:
        "Thank you for ordering at Spicy Cravings! We hope you enjoy our delicious food and have a wonderful dining experience.",
    });
  } catch (e) {
    console.log(`Place order error: ${e.message}`);
    res.status(500);
    res.send("Could not place the order");
  }
});

//order history api: orders placed by the logged-in user, newest first
app.get("/order-history", authenticationToken, async (req, res) => {
  const { username } = req;
  const selectOrdersQuery = `SELECT order_id, order_placed, items_in_cart, total_amount, cart, location
                            FROM order_history
                            WHERE username = ?
                            ORDER BY order_id DESC`;

  try {
    const orders = await db.all(selectOrdersQuery, [username]);
    const formattedOrders = orders.map((order) => {
      let cartItems = [];
      try {
        cartItems = JSON.parse(order.cart) || [];
      } catch (e) {
        cartItems = [];
      }
      return {
        order_id: order.order_id,
        order_placed: order.order_placed,
        items_in_cart: order.items_in_cart,
        total_amount: order.total_amount,
        location: order.location,
        cart_items: cartItems,
      };
    });
    res.send(formattedOrders);
  } catch (e) {
    console.log(`Order history error: ${e.message}`);
    res.status(500);
    res.send("Could not load order history");
  }
});
