const express = require("express");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.log("JWT_SECRET environment variable is not set");
  process.exit(1);
}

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

const initializeDBAndServer = async () => {
  try {
    db = openDatabase(dbPath);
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
  const selectUserQuery = `select username, gender from user where username = ?`;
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
  const selectUserQuery = `select username, firstname, lastname, email, gender from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  res.send(dbUser);
});

//place order api
app.post("/cart", authenticationToken, async (req, res) => {
  const { username } = req;
  const { items, total_price_amount, cart_items, customer_location } = req.body;

  const order_placed_dt = new Date().toISOString();

  console.log("Username:", username);
  console.log("Items:", items);
  console.log("Total Amount:", total_price_amount);
  console.log("Cart Items:", cart_items);
  console.log("Customer Location:", customer_location);
  console.log("Order Placed:", order_placed_dt);

  const placeOrderQuery = `INSERT INTO order_history
                          (username, items_in_cart, total_amount, cart, location, order_placed) 
                            VALUES(?,?,?,?,?,?)`;

  await db.run(placeOrderQuery, [
    username,
    items,
    total_price_amount,
    JSON.stringify(cart_items),

    customer_location,
    order_placed_dt,
  ]);
  res.send(
    "Thank you for ordering at Spicy Cravings! We hope you enjoy our delicious food and have a wonderful dining experience."
  );
});
