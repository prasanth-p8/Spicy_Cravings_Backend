# Spicy Cravings — Backend

REST API for **Spicy Cravings**, an online food ordering site. It handles sign-up and login (password or Google), the menu, placing orders and order history.

- **Live API:** https://spicy-carvings-backend.onrender.com
- **Live site:** https://spicy-cravings.vercel.app
- **Frontend repo:** https://github.com/prasanth-p8/spicy_cravings

## Tech stack

| Area | Used |
| --- | --- |
| Runtime | Node.js 24 |
| Server | Express 4 |
| Database | [Turso](https://turso.tech) (hosted SQLite) in production, through `@libsql/client` over HTTP; a local SQLite file through Node's built-in `node:sqlite` in development. No native packages to compile. |
| Passwords | bcryptjs |
| Auth | JSON Web Tokens (jsonwebtoken) |
| Google sign-in | google-auth-library (verifies Google ID tokens) |
| Hosting | Render |

## Getting started

### Prerequisites

- Node.js **24** (the version Render runs, set in `package.json` `engines`)

### Install

```bash
git clone https://github.com/prasanth-p8/Spicy_Cravings_Backend.git
cd Spicy_Cravings_Backend
npm install
```

### Environment variables

Copy `.env.example` to `.env` and fill it in. `.env` is git-ignored: never commit it.

| Variable | Required | What it is |
| --- | --- | --- |
| `JWT_SECRET` | Yes | Secret used to sign login tokens. The server refuses to start without it. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `PORT` | No | Port to listen on. Defaults to `3000`. |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID. Defaults to the Spicy Cravings client ID. |
| `TURSO_DATABASE_URL` | On Render | Turso database URL, like `libsql://spicy-cravings-<you>.turso.io`. When it is not set, the server uses the local `spicycravings.db` file. |
| `TURSO_AUTH_TOKEN` | With the URL | Turso token for that database. Treat it like a password. |

### Run

```bash
npm run dev    # development: reads .env and restarts on file changes (nodemon)
npm start      # production: reads variables from the environment
```

The server starts on `http://localhost:3000`.

On start-up the server creates any missing tables and updates older databases: it adds the `google_id` and `picture` columns to the `user` table if they are missing. It logs which database it is using.

## Database

The live site keeps its data in **Turso**, a hosted SQLite database, so users and orders survive deploys, restarts and Render's sleep. `db.js` opens Turso when `TURSO_DATABASE_URL` is set and the local file `spicycravings.db` otherwise.

Both have the same three tables:

- **user**: `username` (primary key), `firstname`, `lastname`, `email` (unique), `password` (bcrypt hash), `gender`, `google_id`, `picture`
- **menu**: `item_code`, `item_name`, `category`, `price`, `food_label`, `must_try`, `img_url`
- **order_history**: `order_id`, `username`, `order_placed`, `items_in_cart`, `total_amount`, `cart` (JSON), `location`

To look at it locally with the [sqlite3 command-line tool](https://sqlite.org/download.html):

```bash
sqlite3 spicycravings.db ".tables"
sqlite3 -header -column spicycravings.db "select * from menu limit 5;"
```

> Do not point the live site at the local file: Render's free plan resets its disk on every deploy, restart and sleep, so users and orders saved there are lost.

### Setting up Turso (once)

1. Create a free account at [turso.tech](https://turso.tech) and create a database (for example `spicy-cravings`).
2. Copy its **URL** (`libsql://...`) and create a **token** for it.
3. Add both to your local `.env` as `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
4. Copy the menu, users and orders from `spicycravings.db` into it:

   ```bash
   npm run db:copy-to-turso
   ```

   It stops without changing anything if the Turso tables already have rows, so it is safe to run again.
5. Add the same two variables on Render (see below).

With those two lines in `.env`, `npm run dev` also uses Turso. Remove them to work on the local file again.

## API

Routes marked **auth** need the header `Authorization: Bearer <jwtToken>`, using the token returned by `/login` or `/auth/google`.

### Accounts

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| POST | `/register` | | Create an account. Body: `username`, `firstname`, `lastname`, `email`, `password`, `gender`. |
| POST | `/login` | | Log in. Body: `username`, `password`. Returns `{ jwtToken }`. |
| POST | `/auth/google` | | Sign in with Google. Body: `{ credential }`, the ID token from Google's sign-in button. Returns `{ jwtToken }`. |
| GET | `/` | auth | Current user's `username`, `gender` and `picture`, used by the header. |
| GET | `/profile` | auth | Current user's `username`, `firstname`, `lastname`, `email`, `gender` and `picture`. The password hash is never returned. |

**How Google sign-in works:**
1. The backend checks with Google that the token is genuine and was issued for this app.
2. It then finds the user by Google account. If there's none, it finds them by verified email and links the two.
3. If neither matches, it creates a new user. The username comes from the email, and the password is random, so the account can only sign in through Google.

The Google profile photo is saved in `picture` and refreshed on every Google sign-in.

### Menu

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| GET | `/menu` | auth | Menu items. Optional query parameters: `search_item`, `food_category`, `label`, `order_by` (`item_code`, `item_name`, `category`, `price`, `food_label`, `must_try`) and `order` (`ASC` / `DESC`). |

### Orders

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| POST | `/cart` | auth | Place an order. Body: `items`, `total_price_amount`, `cart_items` (a non-empty array), `customer_location`. Returns `{ order_id, message }`. |
| GET | `/order-history` | auth | The user's past orders, newest first, each with its `cart_items`. |

## Security notes

- All SQL uses bound parameters. Menu sorting only accepts the listed column names.
- Passwords are stored as bcrypt hashes.
- The JWT secret comes from the environment, never from the code.

## Deploying on Render

1. Create a **Web Service** from this repository.
2. Set the build command to `npm install` and the start command to `npm start`.
3. Under **Environment**, add `JWT_SECRET`, `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
4. After deploying, the log should say `Using the Turso database`.
5. Render uses Node 24, as set in `package.json`.
