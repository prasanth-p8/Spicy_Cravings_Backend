const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");
const { openDatabase, prepareSchema } = require("./db");
const {
  COUPONS,
  FEES,
  findCoupon,
  getDiscount,
  getCouponProblem,
  getBill,
} = require("./coupons");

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

// Turso when TURSO_DATABASE_URL is set, the local spicycravings.db otherwise
// (see db.js)
let db = null;

const initializeDBAndServer = async () => {
  try {
    db = openDatabase();
    await prepareSchema(db);
    console.log(
      db.kind === "turso"
        ? "Using the Turso database"
        : "Using the local spicycravings.db file"
    );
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
  if (!dbUser) {
    //the login is for an account that no longer exists
    res.status(401);
    res.send("Invalid JWT Token");
    return;
  }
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
  const selectUserQuery = `select username, firstname, lastname, email, gender, picture,
    google_id is not null as google_linked from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  if (!dbUser) {
    res.status(401);
    res.send("Invalid JWT Token");
    return;
  }
  res.send(dbUser);
});

//place order api
// codes this user has already used, from their order history
const getUsedCouponCodes = async (username) => {
  const rows = await db.all(
    `select distinct coupon_code from order_history
     where username = ? and coupon_code is not null`,
    [username]
  );
  return new Set(rows.map((row) => row.coupon_code));
};

//coupons api: every coupon, and whether this user may still use it
app.get("/coupons", authenticationToken, async (req, res) => {
  try {
    const usedCodes = await getUsedCouponCodes(req.username);
    res.send(
      COUPONS.map((coupon) => ({
        ...coupon,
        //a once-per-user coupon is gone once an order has used it
        available: !(coupon.oncePerUser && usedCodes.has(coupon.code)),
      }))
    );
  } catch (e) {
    console.log(`Coupons error: ${e.message}`);
    res.status(500);
    res.send("Could not load coupons");
  }
});

//fees api: handling and delivery charges, so the cart can show the bill
app.get("/fees", (req, res) => {
  res.send(FEES);
});

app.post("/cart", authenticationToken, async (req, res) => {
  const { username } = req;
  const { cart_items, customer_location, coupon_code, expected_total } =
    req.body;

  if (!Array.isArray(cart_items) || cart_items.length === 0) {
    res.status(400);
    res.send("Cart is empty");
    return;
  }
  const badQuantity = cart_items.some(
    (item) =>
      !item ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 50
  );
  if (badQuantity) {
    res.status(400);
    res.send("Each dish needs a quantity from 1 to 50");
    return;
  }

  const order_placed_dt = new Date().toISOString();

  const placeOrderQuery = `INSERT INTO order_history
                          (username, items_in_cart, total_amount, cart, location, order_placed, item_total, coupon_code, discount, handling_fee, delivery_fee) 
                            VALUES(?,?,?,?,?,?,?,?,?,?,?)`;

  try {
    //the bill uses the menu's own prices, not prices sent by the browser
    const ids = cart_items.map((item) => Number(item.id));
    const menuRows = await db.all(
      `select item_code, price from menu where item_code in (${ids
        .map(() => "?")
        .join(", ")})`,
      ids
    );
    const priceOf = new Map(
      menuRows.map((row) => [Number(row.item_code), Number(row.price)])
    );
    if (ids.some((id) => !priceOf.has(id))) {
      res.status(400);
      res.send("Some dishes in your cart are no longer on the menu");
      return;
    }
    const pricedItems = cart_items.map((item) => ({
      ...item,
      price: priceOf.get(Number(item.id)),
    }));
    const itemTotal = pricedItems.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0
    );

    let coupon = null;
    let discount = 0;
    if (coupon_code) {
      coupon = findCoupon(coupon_code);
      if (!coupon) {
        res.status(400);
        res.send("This coupon code is not valid");
        return;
      }
      const problem = getCouponProblem(
        coupon,
        itemTotal,
        (await getUsedCouponCodes(username)).has(coupon.code)
      );
      if (problem) {
        res.status(400);
        res.send(problem);
        return;
      }
      discount = getDiscount(coupon, itemTotal);
    }
    const bill = getBill(itemTotal, discount);

    //the customer agreed to the amount they saw: if the server's bill is
    //different (eg: a price changed), don't charge it without asking
    if (
      expected_total !== undefined &&
      expected_total !== null &&
      Number(expected_total) !== bill.toPay
    ) {
      res.status(409);
      res.send(
        `Your bill is now ₹${bill.toPay}. Please check it and place the order again.`
      );
      return;
    }

    const dbResponse = await db.run(placeOrderQuery, [
      username,
      pricedItems.length,
      bill.toPay,
      JSON.stringify(pricedItems),
      customer_location,
      order_placed_dt,
      itemTotal,
      coupon ? coupon.code : null,
      discount,
      bill.handlingFee,
      bill.deliveryFee,
    ]);
    res.send({
      order_id: dbResponse.lastID,
      item_total: itemTotal,
      discount,
      coupon_code: coupon ? coupon.code : null,
      handling_fee: bill.handlingFee,
      delivery_fee: bill.deliveryFee,
      total_amount: bill.toPay,
      message:
        "Thank you for ordering at Spicy Cravings! We hope you enjoy our delicious food and have a wonderful dining experience.",
    });
  } catch (e) {
    console.log(`Place order error: ${e.message}`);
    res.status(500);
    res.send("Could not place the order");
  }
});

/* ---------- saved delivery addresses ---------- */

const MAX_ADDRESSES = 20;

// the user's address book as the frontend uses it; makes sure that, when
// there are addresses, exactly one is the delivery address
const getAddressBook = async (username) => {
  const rows = await db.all(
    `select id, tag, address, lat, lng, is_selected from address
     where username = ? order by id`,
    [username]
  );
  let selected = rows.find((row) => row.is_selected);
  if (!selected && rows.length > 0) {
    selected = rows[0];
    await db.run(`update address set is_selected = 1 where id = ?`, [
      selected.id,
    ]);
  }
  return {
    addresses: rows.map(({ id, tag, address, lat, lng }) => ({
      id,
      tag,
      address,
      lat,
      lng,
    })),
    selectedId: selected ? selected.id : null,
  };
};

// checks an address sent by the frontend; returns [error, clean values]
const readAddress = (body = {}) => {
  const tag = typeof body.tag === "string" ? body.tag.trim() : "";
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const toCoordinate = (value) =>
    value === null || value === undefined || value === ""
      ? null
      : Number.isFinite(Number(value))
      ? Number(value)
      : NaN;
  const lat = toCoordinate(body.lat);
  const lng = toCoordinate(body.lng);
  if (tag === "" || tag.length > 30) return ["Give the address a label of up to 30 characters"];
  if (address === "" || address.length > 500) return ["Enter an address of up to 500 characters"];
  if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === null) !== (lng === null)) {
    return ["Location coordinates are not valid"];
  }
  if (lat !== null && (Math.abs(lat) > 90 || Math.abs(lng) > 180)) {
    return ["Location coordinates are not valid"];
  }
  return [null, { tag, address, lat, lng }];
};

const selectAddressRow = async (username, id) => {
  await db.run(`update address set is_selected = 0 where username = ?`, [
    username,
  ]);
  await db.run(
    `update address set is_selected = 1 where id = ? and username = ?`,
    [id, username]
  );
};

// the address must belong to the logged-in user
const findOwnAddress = (username, id) =>
  db.get(`select id, is_selected from address where id = ? and username = ?`, [
    Number(id),
    username,
  ]);

const sendAddressError = (res, e, action) => {
  console.log(`Address ${action} error: ${e.message}`);
  res.status(500);
  res.send(`Could not ${action} the address`);
};

//list saved addresses
app.get("/addresses", authenticationToken, async (req, res) => {
  try {
    res.send(await getAddressBook(req.username));
  } catch (e) {
    sendAddressError(res, e, "load");
  }
});

//add an address; it becomes the delivery address
app.post("/addresses", authenticationToken, async (req, res) => {
  const { username } = req;
  const [error, values] = readAddress(req.body);
  if (error) {
    res.status(400);
    res.send(error);
    return;
  }
  try {
    const { n } = await db.get(
      `select count(*) as n from address where username = ?`,
      [username]
    );
    if (n >= MAX_ADDRESSES) {
      res.status(400);
      res.send(`You can save up to ${MAX_ADDRESSES} addresses`);
      return;
    }
    const { lastID } = await db.run(
      `insert into address (username, tag, address, lat, lng) values (?, ?, ?, ?, ?)`,
      [username, values.tag, values.address, values.lat, values.lng]
    );
    await selectAddressRow(username, lastID);
    res.send({ ...(await getAddressBook(username)), savedId: lastID });
  } catch (e) {
    sendAddressError(res, e, "save");
  }
});

//one-time move of addresses kept in the browser by older versions of the
//site; only runs while the user has no saved addresses, so it can't duplicate
app.post("/addresses/import", authenticationToken, async (req, res) => {
  const { username } = req;
  const { addresses, selectedId } = req.body || {};
  if (!Array.isArray(addresses)) {
    res.status(400);
    res.send("Nothing to import");
    return;
  }
  try {
    const { n } = await db.get(
      `select count(*) as n from address where username = ?`,
      [username]
    );
    if (n === 0) {
      let selectedNewId = null;
      for (const each of addresses.slice(0, MAX_ADDRESSES)) {
        const [error, values] = readAddress(each);
        if (error) continue;
        const { lastID } = await db.run(
          `insert into address (username, tag, address, lat, lng) values (?, ?, ?, ?, ?)`,
          [username, values.tag, values.address, values.lat, values.lng]
        );
        if (each.id !== undefined && each.id === selectedId) selectedNewId = lastID;
      }
      if (selectedNewId !== null) await selectAddressRow(username, selectedNewId);
    }
    res.send(await getAddressBook(username));
  } catch (e) {
    sendAddressError(res, e, "import");
  }
});

//change an address; it becomes the delivery address
app.put("/addresses/:id", authenticationToken, async (req, res) => {
  const { username } = req;
  const [error, values] = readAddress(req.body);
  if (error) {
    res.status(400);
    res.send(error);
    return;
  }
  try {
    const own = await findOwnAddress(username, req.params.id);
    if (!own) {
      res.status(404);
      res.send("Address not found");
      return;
    }
    await db.run(
      `update address set tag = ?, address = ?, lat = ?, lng = ? where id = ? and username = ?`,
      [values.tag, values.address, values.lat, values.lng, own.id, username]
    );
    await selectAddressRow(username, own.id);
    res.send(await getAddressBook(username));
  } catch (e) {
    sendAddressError(res, e, "update");
  }
});

//make an address the delivery address
app.put("/addresses/:id/select", authenticationToken, async (req, res) => {
  const { username } = req;
  try {
    const own = await findOwnAddress(username, req.params.id);
    if (!own) {
      res.status(404);
      res.send("Address not found");
      return;
    }
    await selectAddressRow(username, own.id);
    res.send(await getAddressBook(username));
  } catch (e) {
    sendAddressError(res, e, "select");
  }
});

//delete an address; if it was the delivery address, the oldest remaining
//one takes over
app.delete("/addresses/:id", authenticationToken, async (req, res) => {
  const { username } = req;
  try {
    const own = await findOwnAddress(username, req.params.id);
    if (!own) {
      res.status(404);
      res.send("Address not found");
      return;
    }
    await db.run(`delete from address where id = ? and username = ?`, [
      own.id,
      username,
    ]);
    res.send(await getAddressBook(username));
  } catch (e) {
    sendAddressError(res, e, "delete");
  }
});

/* ---------- editing the profile ---------- */

const GENDERS = ["male", "female", "prefer_not_to_say"];
const USERNAME_PATTERN = /^[A-Za-z0-9_.]{3,30}$/;

// checks the editable details; returns [error, clean values]
const readProfile = (body = {}) => {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const firstname = text(body.firstname);
  const lastname = text(body.lastname);
  const username = text(body.username);
  const gender = text(body.gender);
  if (firstname === "" || firstname.length > 50) {
    return ["Enter a first name of up to 50 characters"];
  }
  if (lastname.length > 50) return ["Last name can be up to 50 characters"];
  if (!USERNAME_PATTERN.test(username)) {
    return [
      "Username needs 3 to 30 letters, numbers, dots or underscores, with no spaces",
    ];
  }
  if (!GENDERS.includes(gender)) return ["Choose a gender option"];
  return [null, { firstname, lastname, username, gender }];
};

//update name, username and gender; the email can't be changed here
app.put("/profile", authenticationToken, async (req, res) => {
  const { username } = req;
  const [error, values] = readProfile(req.body);
  if (error) {
    res.status(400);
    res.send(error);
    return;
  }
  try {
    const renamed = values.username !== username;
    if (renamed) {
      const taken = await db.get(
        `select 1 as found from user where lower(username) = lower(?) and username != ?`,
        [values.username, username]
      );
      if (taken) {
        res.status(400);
        res.send("That username is taken. Try another one.");
        return;
      }
    }
    // one transaction: a new username moves the user's orders and
    // addresses with it (foreign keys are checked when it commits)
    const statements = [["pragma defer_foreign_keys = on"]];
    statements.push([
      `update user set firstname = ?, lastname = ?, gender = ?, username = ? where username = ?`,
      [values.firstname, values.lastname, values.gender, values.username, username],
    ]);
    if (renamed) {
      statements.push([
        `update order_history set username = ? where username = ?`,
        [values.username, username],
      ]);
      statements.push([
        `update address set username = ? where username = ?`,
        [values.username, username],
      ]);
    }
    await db.batch(statements);

    const profile = await db.get(
      `select username, firstname, lastname, email, gender, picture,
        google_id is not null as google_linked from user where username = ?`,
      [values.username]
    );
    res.send({
      profile,
      //logins carry the username, so a new one needs a new login token
      jwtToken: renamed
        ? jwt.sign({ username: values.username }, JWT_SECRET)
        : null,
    });
  } catch (e) {
    console.log(`Profile update error: ${e.message}`);
    res.status(500);
    res.send("Could not save your details");
  }
});

//change the password: needs the current one, except for Google sign-in
//accounts, which may set a password without one
app.put("/profile/password", authenticationToken, async (req, res) => {
  const { username } = req;
  const { current_password, new_password } = req.body || {};
  if (typeof new_password !== "string" || new_password.length < 8) {
    res.status(400);
    res.send("New password needs at least 8 characters");
    return;
  }
  if (new_password.length > 100) {
    res.status(400);
    res.send("New password can be up to 100 characters");
    return;
  }
  try {
    const dbUser = await db.get(
      `select password, google_id from user where username = ?`,
      [username]
    );
    if (!dbUser) {
      res.status(401);
      res.send("Invalid JWT Token");
      return;
    }
    const hasCurrent =
      typeof current_password === "string" && current_password !== "";
    if (!hasCurrent && !dbUser.google_id) {
      res.status(400);
      res.send("Enter your current password");
      return;
    }
    if (hasCurrent && !(await bcrypt.compare(current_password, dbUser.password))) {
      res.status(400);
      res.send("Current password is incorrect");
      return;
    }
    const hashedPassword = await bcrypt.hash(new_password, 10);
    await db.run(`update user set password = ? where username = ?`, [
      hashedPassword,
      username,
    ]);
    res.send({ message: "Password updated" });
  } catch (e) {
    console.log(`Password update error: ${e.message}`);
    res.status(500);
    res.send("Could not change your password");
  }
});

//order history api: orders placed by the logged-in user, newest first
app.get("/order-history", authenticationToken, async (req, res) => {
  const { username } = req;
  const selectOrdersQuery = `SELECT order_id, order_placed, items_in_cart, total_amount, cart, location, item_total, coupon_code, discount, handling_fee, delivery_fee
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
        item_total:
          order.item_total === null || order.item_total === undefined
            ? order.total_amount
            : order.item_total,
        coupon_code: order.coupon_code || null,
        discount: order.discount || 0,
        handling_fee: order.handling_fee || 0,
        delivery_fee: order.delivery_fee || 0,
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
