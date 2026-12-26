# Putting it online: Cloudflare + Supabase

Cloudflare runs the app and serves its screens. Supabase holds the database and
the documents. Nothing is kept on a server's disk, so a redeploy can't lose data.

## Free or paid

| | Free | Paid |
|---|---|---|
| Cloudflare Workers | 100,000 requests a day, 10 ms of processor time and 50 outside calls per request | $5/month: far higher limits |
| Supabase | 500 MB database, 1 GB of files, **no backups**, sleeps after about a week unused | Pro, $25/month: daily database backups, never sleeps |

Prices and limits as of December 2026; check both sites before paying.

**The free plans are for trying it out, with made-up people and bank details.**
Signing a document or making a paystub PDF takes more than 10 ms of processor
time, so Cloudflare may refuse some of them on the free plan. An alert to more
than about 50 devices goes over the free call limit too.

## Setting up

You need a Cloudflare account, a Supabase account, Node 22.12 or newer, and
`npm install` run in this folder.

`node scripts/setup.js` does all of this for a brand-new app, and can be run
again if it stops partway. By hand:

1. **Supabase:** make a project in the region nearest the team. In the SQL
   editor, run `supabase/migrations/20261225000000_init.sql` once.

2. **Connect Cloudflare to the database.** Supabase's *Connect* button shows the
   addresses. Use the *direct connection*, or the *session pooler* if Cloudflare
   can't reach that one. Not the transaction pooler.

   ```bash
   npx wrangler hyperdrive create ee-database --caching-disabled --connection-string="postgres://…"
   ```

   Put the id it prints into `wrangler.jsonc`, in place of the zeros.
   `--caching-disabled` matters: with caching on, people see old schedules and
   punches for up to a minute after a change.

3. **Settings.** Make the keys for a brand-new app (skip this when moving from
   the old server; the import below writes the file instead):

   ```bash
   node -e "require('./scripts/local').makeSecrets().then((s) => console.log(JSON.stringify(s, null, 2)))" > cloudflare-secrets.json
   ```

   Add the others you need from the table below to that file.

4. **Deploy**, then send the settings:

   ```bash
   npx wrangler deploy
   ```

   ```bash
   npx wrangler secret bulk cloudflare-secrets.json
   ```

   Keep a copy of the keys in a password manager, then delete the file.

5. Open the address and check `/api/health` says `"ok": true`. On a new app,
   **sign up first: the first account becomes the admin.**

To keep each tap quick, add `"placement": { "region": "aws:us-west-1" }` to
`wrangler.jsonc`, with your Supabase project's region.

## Settings

| Name | Needed | What it is |
|---|---|---|
| `SESSION_SECRET` | yes | Signs people's sign-ins. Change it and everyone is signed out |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | yes | Phone alerts. Change them and every phone must turn alerts on again |
| `PAYROLL_AES_KEY` | yes | Locks bank account numbers. Lose it and people re-enter them |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | yes | Where documents are kept (Supabase → Project Settings → API keys) |
| `APP_TZ` | yes | Like `America/Los_Angeles`. Decides which day a punch counts toward, and so overtime and pay |
| `VAPID_CONTACT` | recommended | `mailto:you@yourdomain.com`, for the alert services |
| `PUBLIC_URL` | no | Address printed in tip QR codes |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | for real texts | From Twilio. Without them, texts go out as app alerts |
| `FCM_SERVICE_ACCOUNT`, `APNS_*` | for store apps | See [MOBILE.md](MOBILE.md) |
| `PAYROLL_AES_KEY_OLD` | only when changing keys | The previous key, so older bank details still open |

`SUPABASE_SECRET_KEY` opens everything. It belongs only in Cloudflare's secrets.

## Moving from the old server

Rehearse once with a copy. For the real move, pick a quiet hour when nobody is
clocked in.

1. Stop the old app, so nothing changes during the copy, and get its whole data
   folder (`/data` on Railway), including any `app.db-wal` file.
2. Against an empty Supabase project that has had step 1 above:

   ```bash
   DATABASE_URL="postgres://…" SUPABASE_URL="https://….supabase.co" SUPABASE_SECRET_KEY="…" node scripts/import.js path/to/data
   ```

   If the old server had a `PAYROLL_KEY`, set it here as well. The import reads
   every value and file back and compares it. If anything differs, the database
   is left empty.
3. Send the keys it writes (steps 3 and 4 above). PINs and bank details carry
   over.
4. The web address changes, so people sign in once with the same PIN, add the
   new address to their home screen and turn alerts on again. Printed tip codes
   need reprinting. Keeping your own domain name avoids all of this.
5. Leave the old server stopped but not deleted for a couple of weeks. Anything
   entered in the new app does not flow back to it.

## Backups

Supabase Pro backs up the **database** daily. It does **not** back up the
files: signed documents and photos. Download the `documents` bucket now and
then. The timesheet CSV is not a backup.

## On your own computer

`npm run dev` runs the whole app at http://localhost:3000 with no accounts, on
Cloudflare's own runtime with a small Postgres in `data/`.
