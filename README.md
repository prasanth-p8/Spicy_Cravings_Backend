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
| Database | SQLite, through Node's built-in `node:sqlite` (no native packages to compile) |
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

### Run

```bash
npm run dev    # development: reads .env and restarts on file changes (nodemon)
npm start      # production: reads variables from the environment
```

The server starts on `http://localhost:3000`.

On start-up the server also updates older databases: it adds the `google_id` and `picture` columns to the `user` table if they are missing.

## Database

The SQLite file `spicycravings.db` is in the repository and contains three tables:

- **user**: `username` (primary key), `firstname`, `lastname`, `email` (unique), `password` (bcrypt hash), `gender`, `google_id`, `picture`
- **menu**: `item_code`, `item_name`, `category`, `price`, `food_label`, `must_try`, `img_url`
- **order_history**: `order_id`, `username`, `order_placed`, `items_in_cart`, `total_amount`, `cart` (JSON), `location`

To look at it locally with the [sqlite3 command-line tool](https://sqlite.org/download.html):

```bash
sqlite3 spicycravings.db ".tables"
sqlite3 -header -column spicycravings.db "select * from menu limit 5;"
```

> Render's free plan resets its disk on every deploy or restart, so users and orders created on the live site are not kept permanently.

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
3. Under **Environment**, add `JWT_SECRET`.
4. Render uses Node 24, as set in `package.json`.
