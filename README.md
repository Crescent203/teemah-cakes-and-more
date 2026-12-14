# Teemah Cakes and More: website and backend

Bakery and lifestyle online shop for Ibadan, Nigeria, delivering nationwide. One Cloudflare Worker serves the website and the backend, and keeps orders in a D1 database.

> STATUS: NOT LIVE. Nothing here has been deployed or tested on real Cloudflare. The website pages still run in "demo mode" (orders saved only in each phone's browser) until the next build step connects them to the backend. See "What is not finished" at the bottom.

## Folder map
```
teemah-cakes/
  README.md            this guide
  wrangler.jsonc       settings: ties together website, backend, database (you edit ONE line)
  package.json         project info
  env.example          list of settings and secrets (no real values)
  .gitignore           keeps secrets and junk out of GitHub
  public/              what visitors see
    index.html         the whole website (shop, product pages, cart, checkout, custom cakes, tracking, owner dashboard)
    setup.html         one-time page to create the owner login
    assets/            logo and product photos (13 jpg files)
  src/                 backend code
    index.js           the rules: orders, tracking, owner login, owner actions, alerts
    validate.js        checks phone numbers, addresses, states, dates
    auth.js            password hashing, sessions
    notify.js          email and WhatsApp alert sending
  migrations/          database setup, run in order
    0001_init.sql      creates the tables
    0002_seed_products.sql   adds the 13 products (prices empty)
  tests/api.test.mjs   automatic checks (optional to upload)
  docs/NOTIFICATIONS.md   how to turn on email and WhatsApp alerts
```

## Part 1: put the files on GitHub (Android, browser only)
GitHub in a phone browser cannot upload whole folders, so you do it folder by folder.
1. Make a free account at github.com. Tap **+ > New repository**. Name it `teemah-cakes`. Choose **Private**. Tap **Create repository**.
2. Unzip the project: open **Files by Google**, find `teemah-cakes-project.zip` in Downloads, tap it, tap **Extract**.
3. Root files: in the repo tap **Add file > Upload files**, choose these from the extracted `teemah-cakes` folder: `README.md`, `wrangler.jsonc`, `package.json`, `env.example`, `.gitignore`. If `.gitignore` is hidden in the picker, skip it, then tap **Add file > Create new file**, name it `.gitignore`, and type the 5 lines `node_modules/`, `.dev.vars`, `.env`, `.wrangler/`, `*.log`. Tap **Commit changes**.
4. For each folder below, first create it: **Add file > Create new file**, type the name with a slash, for example `src/keep.txt`, type any word in the box, **Commit**. Then open that folder in the repo, tap **Add file > Upload files**, pick ALL the files from the same folder on your phone, **Commit**. (The `keep.txt` file can stay.)
   - `src/` upload: `index.js`, `validate.js`, `auth.js`, `notify.js`
   - `migrations/` upload: `0001_init.sql`, `0002_seed_products.sql`
   - `public/` upload: `index.html`, `setup.html`
   - `public/assets/` upload: all 13 `.jpg` files
   - `docs/` upload: `NOTIFICATIONS.md`
   - `tests/` (optional) upload: `api.test.mjs`
5. Check the repo shows the same folder map as above.

## Part 2: create the database (Cloudflare, browser only)
Cloudflare changes its menus now and then, so names may differ a little.
1. Sign up free at dash.cloudflare.com.
2. Open **Storage & databases > D1 SQL database > Create database**. Name it `teemah-db`.
3. Open the new database and copy its **Database ID** (a long code).
4. In GitHub open `wrangler.jsonc`, tap the pencil, replace `PASTE-YOUR-DATABASE-ID-HERE` with that code (keep the quotes), **Commit**.
5. In the database, open the **Console** tab. Open `migrations/0001_init.sql` in GitHub, tap **Raw**, copy everything, paste into the console, tap **Execute**. If it complains, run it one `CREATE` at a time. Then do the same with `0002_seed_products.sql`.
6. Check: the Tables list should show products, requests, request_items, events, payments, outbox, owners, sessions, rate_limits.

## Part 3: deploy
1. In Cloudflare open **Workers & Pages > Create > Import a repository** (or Connect to Git). Link GitHub, allow access to the `teemah-cakes` repo only, pick it, keep the default settings, **Save and Deploy**.
2. Open the Worker's **Settings > Variables and Secrets** and add a **Secret** named `SETUP_TOKEN` with a long random phrase you invent. Write it down somewhere safe.
3. Open `https://YOUR-WORKER-ADDRESS/api/health`. It should show `{"ok":true}`. Then `/api/products` should list 13 products.
4. Open `/setup.html`, enter the token, your email, and a new password of 12+ characters. Then DELETE the `SETUP_TOKEN` secret.

## Part 4: alerts (later)
Follow `docs/NOTIFICATIONS.md`. Until then every alert shows `not_configured`.

## Safety notes
- Never type passwords, tokens or keys into any file in GitHub. Secrets go only in Cloudflare Settings.
- Back up before changes: in the D1 database use Export, and keep the migration files. Never edit an old migration; add a new numbered one.
- Add Cloudflare rate limiting rules on `/api/*` for extra protection against spam.

## What is not finished
1. The website is not yet connected to the backend (biggest gap). Until the next build step, orders still stay in each browser, and the owner dashboard cannot yet read the shared database or use the owner login.
2. Old browser-only demo data has no import tool yet (it is not deleted; a backup and import step is planned).
3. Nothing has been deployed or tested on real Cloudflare or D1. The Cloudflare menu steps above are from memory and may differ.
4. Email and WhatsApp alerts are untested with real accounts.
5. Payments are manual only: the owner confirms after checking the money. No payment provider is connected.
6. Reference images for custom cakes save only the file name. Photo storage needs another service.
