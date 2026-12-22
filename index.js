const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");
const { createLimiter, tooManyMessage } = require("./limits");
const { isMailReady, sendMail } = require("./mailer");
const {
  getUsernameProblem,
  getUsernameCandidates,
  pickGoogleUsername,
} = require("./usernames");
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

// wrong passwords: 8 tries per 15 minutes from one address
const loginLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 8 });
// new accounts: 10 per hour from one address
const registerLimiter = createLimiter({ windowMs: 60 * 60 * 1000, max: 10 });

// "is this username free?" checks while typing: 100 per 10 minutes
const usernameCheckLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 100 });
// reset code emails: 5 per hour from one address
const resetLimiter = createLimiter({ windowMs: 60 * 60 * 1000, max: 5 });

// how long a login lasts before the user has to log in again
const LOGIN_DAYS = 30;
const signLoginToken = (username) =>
  jwt.sign({ username }, JWT_SECRET, { expiresIn: `${LOGIN_DAYS}d` });

const app = express();
// Render puts one proxy in front of the server; this makes req.ip the
// visitor's address rather than the proxy's
app.set("trust proxy", 1);
app.use(cors());
// room for an uploaded profile photo (the site sends one of about 30-60kb)
app.use(express.json({ limit: "300kb" }));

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

// "Ravi" and "ravi" count as the same username
const isUsernameTaken = async (username) =>
  Boolean(
    await db.get(
      `select 1 as found from user where lower(username) = lower(?)`,
      [username]
    )
  );

const SUGGESTIONS_SHOWN = 4;
const suggestUsernames = async (values) => {
  const candidates = getUsernameCandidates(values);
  const rows = await db.all(
    `select lower(username) as name from user
     where lower(username) in (${candidates.map(() => "?").join(", ")})`,
    candidates
  );
  const taken = new Set(rows.map((row) => row.name));
  return candidates
    .filter((name) => !taken.has(name))
    .slice(0, SUGGESTIONS_SHOWN);
};

//username check api, for the Register and Profile pages: can this username be used, and
//if not, why and which similar ones are free
app.post("/username-check", async (req, res) => {
  const wait = usernameCheckLimiter.waitMinutes(req.ip);
  if (wait > 0) {
    res.status(429);
    res.send(tooManyMessage(wait));
    return;
  }
  usernameCheckLimiter.add(req.ip);
  const text = (value) =>
    typeof value === "string" ? value.trim().slice(0, 100) : "";
  const username = text(req.body.username);
  try {
    let problem = getUsernameProblem(username);
    if (!problem && (await isUsernameTaken(username))) {
      problem = "That username is taken";
    }
    res.send({
      available: problem === null,
      problem,
      suggestions: problem
        ? await suggestUsernames({
            username,
            firstname: text(req.body.firstname),
            lastname: text(req.body.lastname),
          })
        : [],
    });
  } catch (e) {
    console.log(`Username check error: ${e.message}`);
    res.status(500);
    res.send("Could not check the username");
  }
});

//register user api
app.post("/register", async (req, res) => {
  const wait = registerLimiter.waitMinutes(req.ip);
  if (wait > 0) {
    res.status(429);
    res.send(tooManyMessage(wait));
    return;
  }
  registerLimiter.add(req.ip);
  const { firstname, lastname, password, gender } = req.body;
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const username = text(req.body.username);
  const email = text(req.body.email);
  const problem =
    getUsernameProblem(username) ||
    (email === "" ? "Enter your email" : null) ||
    (typeof password !== "string" || password.length < 8
      ? "Password needs at least 8 characters"
      : null);
  if (problem) {
    res.status(400);
    res.send(problem);
    return;
  }
  try {
    //409 tells the page to show free usernames
    if (await isUsernameTaken(username)) {
      res.status(409);
      res.send("That username is taken");
      return;
    }
    const emailUsed = await db.get(
      `select 1 as found from user where lower(email) = lower(?)`,
      [email]
    );
    if (emailUsed) {
      res.status(400);
      res.send("That email already has an account. Try logging in.");
      return;
    }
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
  } catch (e) {
    console.log(`Register error: ${e.message}`);
    res.status(500);
    res.send("Could not create your account. Please try again.");
  }
});

//login user api
app.post("/login", async (req, res) => {
  const wait = loginLimiter.waitMinutes(req.ip);
  if (wait > 0) {
    res.status(429);
    res.send(tooManyMessage(wait));
    return;
  }
  const { username, password } = req.body;
  const selectUserQuery = `select * from user where username = ?`;
  const dbUser = await db.get(selectUserQuery, [username]);
  if (dbUser !== undefined) {
    //google-only accounts have no password
    const isPasswordMatched =
      typeof password === "string" &&
      typeof dbUser.password === "string" &&
      (await bcrypt.compare(password, dbUser.password));
    if (isPasswordMatched) {
      loginLimiter.reset(req.ip);
      const jwtToken = signLoginToken(dbUser.username);
      res.send({ jwtToken });
    } else {
      loginLimiter.add(req.ip);
      res.status(400);
      res.send("Invalid password");
    }
  } else {
    loginLimiter.add(req.ip);
    res.status(400);
    res.send("Invalid username");
  }
});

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
      // Keep the photo current if they changed it on Google, unless they
      // uploaded their own (stored as a data: address)
      await db.run(
        `update user set picture = ? where username = ?
         and (picture is null or picture not like 'data:%')`,
        [picture, dbUser.username]
      );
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
          `update user set google_id = ?,
           picture = case when picture like 'data:%' then picture else ? end
           where username = ?`,
          [sub, picture, dbUser.username]
        );
      } else {
        // First visit: create the account. Its password is random and never
        // shown, so this account can only sign in through Google.
        const username = await pickGoogleUsername(
          { email, firstname: given_name, lastname: family_name },
          suggestUsernames
        );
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

    const jwtToken = signLoginToken(dbUser.username);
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
    // maxAge also ends logins made before tokens carried an expiry date
    jwt.verify(
      jwtToken,
      JWT_SECRET,
      { maxAge: `${LOGIN_DAYS}d` },
      (error, payload) => {
        if (error) {
          res.status(401);
          res.send("Invalid JWT Token");
        } else {
          req.username = payload.username;
          next();
        }
      }
    );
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

//coupons api: every coupon, and whether this user may still use it.
//With ?item_total=950 each coupon also says what it saves on that total
//(discount) and why it can't be used (problem, or null), so the cart page
//shows the server's own sums instead of repeating them.
app.get("/coupons", authenticationToken, async (req, res) => {
  try {
    const usedCodes = await getUsedCouponCodes(req.username);
    const itemTotal = Number(req.query.item_total);
    const hasTotal =
      req.query.item_total !== undefined &&
      Number.isInteger(itemTotal) &&
      itemTotal >= 0;
    res.send(
      COUPONS.map((coupon) => {
        //a once-per-user coupon is gone once an order has used it
        const alreadyUsed = coupon.oncePerUser && usedCodes.has(coupon.code);
        const details = { ...coupon, available: !alreadyUsed };
        if (hasTotal) {
          details.itemTotal = itemTotal;
          details.problem = getCouponProblem(coupon, itemTotal, alreadyUsed);
          details.discount = details.problem ? 0 : getDiscount(coupon, itemTotal);
        }
        return details;
      })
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

// checks the editable details; returns [error, clean values]. A username that
// isn't changing is kept as it is, even if it was made before today's rules
const readProfile = (body = {}, currentUsername) => {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const firstname = text(body.firstname);
  const lastname = text(body.lastname);
  const username = text(body.username);
  const gender = text(body.gender);
  if (firstname === "" || firstname.length > 50) {
    return ["Enter a first name of up to 50 characters"];
  }
  if (lastname.length > 50) return ["Last name can be up to 50 characters"];
  const usernameProblem =
    username === currentUsername ? null : getUsernameProblem(username);
  if (usernameProblem) return [usernameProblem];
  if (!GENDERS.includes(gender)) return ["Choose a gender option"];
  return [null, { firstname, lastname, username, gender }];
};

//update name, username and gender; the email can't be changed here
app.put("/profile", authenticationToken, async (req, res) => {
  const { username } = req;
  const [error, values] = readProfile(req.body, username);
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
        //409 tells the page to show free usernames
        res.status(409);
        res.send("That username is taken");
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
      statements.push([
        `update saved_cart set username = ? where username = ?`,
        [values.username, username],
      ]);
      statements.push([
        `update password_reset set username = ? where username = ?`,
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
        ? signLoginToken(values.username)
        : null,
    });
  } catch (e) {
    console.log(`Profile update error: ${e.message}`);
    res.status(500);
    res.send("Could not save your details");
  }
});

// an uploaded photo: a data address holding a real JPEG, PNG or WebP image
const MAX_PICTURE_LENGTH = 250000; // characters, about 180kb of image
const readPicture = (picture) => {
  if (typeof picture !== "string" || picture.length > MAX_PICTURE_LENGTH) {
    return null;
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
    picture
  );
  if (!match) return null;
  // check the file itself, not only what the address claims
  const bytes = Buffer.from(match[2], "base64");
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.slice(0, 8).equals(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  );
  const isWebp =
    bytes.slice(0, 4).toString("ascii") === "RIFF" &&
    bytes.slice(8, 12).toString("ascii") === "WEBP";
  const ok = { jpeg: isJpeg, png: isPng, webp: isWebp }[match[1]];
  return ok ? picture : null;
};

const selectProfile = (username) =>
  db.get(
    `select username, firstname, lastname, email, gender, picture,
      google_id is not null as google_linked from user where username = ?`,
    [username]
  );

//upload a profile photo
app.put("/profile/picture", authenticationToken, async (req, res) => {
  const picture = readPicture(req.body && req.body.picture);
  if (!picture) {
    res.status(400);
    res.send("Choose a JPG, PNG or WebP image");
    return;
  }
  try {
    await db.run(`update user set picture = ? where username = ?`, [
      picture,
      req.username,
    ]);
    res.send({ profile: await selectProfile(req.username) });
  } catch (e) {
    console.log(`Picture update error: ${e.message}`);
    res.status(500);
    res.send("Could not save your photo");
  }
});

//remove the profile photo: the avatar goes back to the default one
app.delete("/profile/picture", authenticationToken, async (req, res) => {
  try {
    await db.run(`update user set picture = null where username = ?`, [
      req.username,
    ]);
    res.send({ profile: await selectProfile(req.username) });
  } catch (e) {
    console.log(`Picture remove error: ${e.message}`);
    res.status(500);
    res.send("Could not remove your photo");
  }
});

// ---------- saved cart ----------
// GET /saved-cart: the account's cart, with each dish's details from today's
// menu (dishes no longer on the menu are left out).
// PUT /saved-cart { items: [{ id, quantity }] }: replaces it.
const MAX_CART_DISHES = 50;

app.get("/saved-cart", authenticationToken, async (req, res) => {
  try {
    const row = await db.get(`select items from saved_cart where username = ?`, [
      req.username,
    ]);
    let saved = [];
    try {
      saved = row ? JSON.parse(row.items) : [];
    } catch (error) {
      saved = [];
    }
    if (!Array.isArray(saved) || saved.length === 0) {
      res.send({ items: [] });
      return;
    }
    const ids = saved.map((item) => Number(item.id));
    const dishes = await db.all(
      `select * from menu where item_code in (${ids.map(() => "?").join(", ")})`,
      ids
    );
    const byId = new Map(dishes.map((dish) => [Number(dish.item_code), dish]));
    const items = saved
      .filter((item) => byId.has(Number(item.id)))
      .map((item) => {
        const dish = byId.get(Number(item.id));
        return {
          id: dish.item_code,
          itemName: dish.item_name,
          category: dish.category,
          price: dish.price,
          foodLabel: dish.food_label,
          mustTry: dish.must_try,
          imgUrl: dish.img_url,
          quantity: item.quantity,
        };
      });
    res.send({ items });
  } catch (e) {
    console.log(`Saved cart error: ${e.message}`);
    res.status(500);
    res.send("Could not load your cart");
  }
});

app.put("/saved-cart", authenticationToken, async (req, res) => {
  const { items } = req.body || {};
  const valid =
    Array.isArray(items) &&
    items.length <= MAX_CART_DISHES &&
    items.every(
      (item) =>
        item &&
        Number.isInteger(Number(item.id)) &&
        Number.isInteger(item.quantity) &&
        item.quantity >= 1 &&
        item.quantity <= 50
    );
  if (!valid) {
    res.status(400);
    res.send("Each dish needs an id and a quantity from 1 to 50");
    return;
  }
  try {
    const stored = JSON.stringify(
      items.map((item) => ({ id: Number(item.id), quantity: item.quantity }))
    );
    await db.run(
      `insert into saved_cart (username, items, updated_at) values (?, ?, ?)
       on conflict(username) do update set
         items = excluded.items, updated_at = excluded.updated_at`,
      [req.username, stored, Date.now()]
    );
    res.send({ saved: true });
  } catch (e) {
    console.log(`Saved cart error: ${e.message}`);
    res.status(500);
    res.send("Could not save your cart");
  }
});

// ---------- forgot password ----------
// 1. POST /password-reset/request { account }: account is a username or an
//    email. Emails a 6-digit code that works for 15 minutes.
// 2. POST /password-reset/confirm { account, code, password }: sets the new
//    password. 5 wrong codes and the code stops working.
const RESET_MINUTES = 15;
const RESET_MAX_TRIES = 5;

const hashResetCode = (username, code) =>
  crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${username}:${code}`)
    .digest("hex");

const findAccount = (account) =>
  typeof account === "string" && account.trim() !== ""
    ? db.get(
        `select username, email, firstname from user
         where username = ? or lower(email) = lower(?)`,
        [account.trim(), account.trim()]
      )
    : undefined;

app.post("/password-reset/request", async (req, res) => {
  if (!isMailReady()) {
    res.status(503);
    res.send(
      "Password reset by email isn't switched on yet. Please contact us to reset your password."
    );
    return;
  }
  const wait = resetLimiter.waitMinutes(req.ip);
  if (wait > 0) {
    res.status(429);
    res.send(tooManyMessage(wait));
    return;
  }
  resetLimiter.add(req.ip);
  //the same answer whether or not the account exists, so this can't be
  //used to find out who has an account
  const answer = {
    message:
      "If that account exists, we've emailed a 6-digit code to its email address.",
  };
  try {
    const user = await findAccount(req.body.account);
    if (!user || !user.email) {
      res.send(answer);
      return;
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    await db.run(
      `insert into password_reset (username, code_hash, expires_at, attempts)
       values (?, ?, ?, 0)
       on conflict(username) do update set
         code_hash = excluded.code_hash,
         expires_at = excluded.expires_at,
         attempts = 0`,
      [
        user.username,
        hashResetCode(user.username, code),
        Date.now() + RESET_MINUTES * 60 * 1000,
      ]
    );
    const name = user.firstname || user.username;
    await sendMail({
      to: user.email,
      subject: `Your Spicy Cravings reset code: ${code}`,
      text: `Hi ${name},\n\nYour code to reset the password for @${user.username} is ${code}. It works for ${RESET_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email; your password stays the same.`,
      html: `<p>Hi ${name},</p><p>Your code to reset the password for <b>@${user.username}</b> is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>It works for ${RESET_MINUTES} minutes.</p><p style="color:#666">If you didn't ask for this, you can ignore this email; your password stays the same.</p>`,
    });
    res.send(answer);
  } catch (e) {
    console.log(`Password reset error: ${e.message}`);
    res.status(500);
    res.send("Couldn't send the code right now. Please try again.");
  }
});

app.post("/password-reset/confirm", async (req, res) => {
  const { account, code, password } = req.body;
  if (typeof password !== "string" || password.length < 8) {
    res.status(400);
    res.send("New password needs at least 8 characters");
    return;
  }
  if (password.length > 100) {
    res.status(400);
    res.send("New password can be at most 100 characters");
    return;
  }
  const wrongCode = "That code is wrong or has expired. Ask for a new one.";
  try {
    const user = await findAccount(account);
    const reset = user
      ? await db.get(`select * from password_reset where username = ?`, [
          user.username,
        ])
      : undefined;
    if (!reset || reset.expires_at < Date.now() || reset.attempts >= RESET_MAX_TRIES) {
      res.status(400);
      res.send(wrongCode);
      return;
    }
    const given = hashResetCode(user.username, String(code || "").trim());
    const matches =
      given.length === reset.code_hash.length &&
      crypto.timingSafeEqual(Buffer.from(given), Buffer.from(reset.code_hash));
    if (!matches) {
      await db.run(
        `update password_reset set attempts = attempts + 1 where username = ?`,
        [user.username]
      );
      res.status(400);
      res.send(wrongCode);
      return;
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    await db.batch([
      [`update user set password = ? where username = ?`, [hashedPassword, user.username]],
      [`delete from password_reset where username = ?`, [user.username]],
    ]);
    res.send({ message: "Your password is changed. You can log in now." });
  } catch (e) {
    console.log(`Password reset error: ${e.message}`);
    res.status(500);
    res.send("Couldn't change the password right now. Please try again.");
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
