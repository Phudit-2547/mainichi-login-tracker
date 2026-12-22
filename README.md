# Mainichi — gacha login tracker

A single-page checklist for daily gacha game logins. Each game resets at its own custom time, not midnight. Sign in with a **passkey** (Face ID / Touch ID / Windows Hello) to sync across devices, or fall back to a **sync code** — any word you pick, copied across devices.

## Stack

- **Frontend:** single static `index.html`, no build step, no external scripts
- **Backend:** Vercel serverless functions in `api/`
- **DB:** Neon serverless Postgres (free tier is enough)

## Streaks & check-in history

Each game stores a `history` array of `YYYY-MM-DD` day keys — the **local calendar date of the daily cycle's start** for every cycle you checked in. The streak counts consecutive days backward from today's cycle (or yesterday's, if you just haven't checked in yet today; miss a full day and it resets to 0). A small "+ yesterday" button on each row (and a toggle in the edit modal) lets you repair a streak if you logged in but forgot to tick the box.

Each game is **anchored to a fixed IANA timezone** chosen when you create it (defaults to the device's current zone, editable in the game's settings). The reset boundary and streak are computed in that zone on every device, so they don't shift when you change a device's clock or view the app from another timezone. Pre-timezone games are seeded with the current device zone on first load — edit any that should be anchored elsewhere.

The server stores the authoritative history. Each check or undo sends an explicit game ID, cycle date and desired state immediately. Pending edits stay on this device until acknowledged and retry on reconnect or the next pull. An offline tick cannot suppress a reminder until it reaches the server. Older clients can add days but must reload to undo them. Push messages already accepted by the delivery service can still arrive after a check-in.

## Archiving games

Open a game's edit dialog and choose **Archive** when you stop playing it. Archived games disappear from Today, All Games, and the active game sidebar; they are also excluded from reset reminders. Their settings and complete check-in history remain synced. Use the **Archived** view to inspect, restore, or permanently delete them.

## How sync works

Both auth methods address the same server row (`gacha_data`, keyed by a text key):

- **Sync code:** type any word or phrase in the sidebar, copy it to other devices. The code IS the auth — anyone with the code can read/write that row.
- **Passkey:** "Create account" mints an account whose `data_key` is a random key — or, if the device already has a sync code, **the account claims that code**, so your existing data attaches instantly and the code keeps working as a fallback on other devices. "Sign in with passkey" never creates an account; an unknown passkey gets a clear error (this is deliberate — the old auto-register fallback minted duplicate empty accounts). An optional **account name** at creation becomes the passkey's label in your password manager (blank → auto-generated like `calm-river`); it can't be changed after creation because it's baked into the passkey.

The signed-in card always shows which key the account syncs through (`syncing via 86eki`, or `private data key` for a random one). **link sync code** rebinds a signed-in account to any code via `POST /api/claim`: games from the code's row and the account's row are merged (union by id, check-in histories unioned — nothing lost), the old private row is cleaned up, and the code keeps working directly on other devices. Linking a code that belongs to another passkey account is rejected.

**Lost passkey?** Create a new account with the same sync code set: the app detects the code is claimed and offers to re-link it to the new passkey. Confirming deletes the old account (its passkeys and sessions stop working); the games are keyed by the code and survive untouched. Knowing the code is the authority here — the code has always been a full read/write bearer secret for that data, so keep it private.

Passkey ceremonies are bound to a server-issued `ceremonyId` (single-use challenge). Sessions are 90-day bearer tokens; `/api/sync` accepts either `?device_id=<code>` or `Authorization: Bearer <token>`.

### WebAuthn scoping

Passkeys are scoped to the RP ID (`RP_ID` env var, default `mainichi-login-tracker.vercel.app`). `localhost` is special-cased so `vercel dev` works. Passkeys created on a Vercel *preview* URL cannot work on production — that's a WebAuthn property, use sync codes on previews.

## First-time setup

### 1. Create the Neon database

1. Sign up at https://neon.tech
2. Create a new project (free tier)
3. Copy the connection string (starts with `postgresql://...`)

### 2. Deploy to Vercel

```bash
npm install
npx vercel
```

Then in Vercel dashboard → Settings → Environment Variables, add:

| Key | Value |
|---|---|
| `DATABASE_URL` | your Neon connection string |
| `RP_ID` | *(optional)* your production hostname, if not the default |
| `EXPECTED_ORIGIN` | *(optional)* full https origin, if not `https://$RP_ID` |

Then redeploy:

```bash
npx vercel --prod
```

Schema (including parking any tables left by earlier versions as `*_legacy`) bootstraps automatically on first request.

### 3. Push reminders — the header bell (zero setup)

YouTube-style notifications ("Genshin resets in 45m and you haven't logged in — 🔥 12-day streak on the line"), delivered by the OS even with the app closed. Each subscribed device gets one grouped notification per cycle when a game is still unchecked within `NOTIFY_LEAD_MINUTES` (default 90) of its reset. Follow-device games use the timezone stored with that device's push subscription, so the same account can be used across countries without one device moving another device's reminder window.

**Just tap the bell in the header** (with a sync code or passkey set — reminders are computed from the synced games). Every subscribed device of the same account gets the reminders. Everything self-configures: the server generates and stores its own VAPID keys on first use, and `.github/workflows/notify.yml` pings `/api/notify` once per hour against the default production URL with no secrets required. The endpoint is concurrency-throttled and returns aggregate-only status data.

**iPhone/iPad:** Safari can only receive push from an installed web app — Share → **Add to Home Screen**, open Mainichi from there, then tap the bell (iOS 16.4+, Apple's rule for every website incl. YouTube). Android and desktop work directly.

**Daily summary & quiet hours (bell menu):** once notifications are on, tap the bell. *Daily summary* (default **22:00**, device-local; the scheduler runs hourly, so allow up to an hour) sends one recap of what's checked and what's left, e.g. *"Mainichi — 2/3 checked today · ✓ Genshin, HSR · ✗ ZZZ"*, even when everything is checked, since that's when a mistaken tick would otherwise go unnoticed. 22:00 comes from real usage: it falls after both the morning and evening check-in sessions and before every game's next reset. *Quiet hours* (default **00:00–07:00**) mean no pings while you sleep: a reminder whose reset falls inside quiet hours is sent at the last check before they start instead (the reset would have passed by wake-up). Both are stored per device in `push_subs` (`digest_hour`, `quiet_start`/`quiet_end`) and set via `PATCH /api/push`.

Optional hardening / overrides (env vars on Vercel): `NOTIFY_SECRET` locks `/api/notify` (mirror it in the repo's Actions secrets along with `NOTIFY_URL` if your domain differs from the default); `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` override the self-generated keys; `NOTIFY_LEAD_MINUTES` tunes the reminder lead time; `NOTIFY_MIN_INTERVAL_MINUTES` tunes the server-side scheduler throttle. Note: GitHub pauses scheduled workflows after ~60 days without repo activity; the Actions tab re-enables them in one click.

## Project layout

```
gacha-tracker/
├── index.html               # the app (Things 3 UI, streaks, drag-to-reorder)
├── api/
│   ├── sync.js              # GET/POST /api/sync (sync code or bearer session)
│   ├── passkey-register.js  # begin/finish create-account
│   ├── passkey-login.js     # begin/finish sign-in (never registers)
│   ├── claim.js             # link a sync code to a signed-in account (merge)
│   ├── me.js                # GET session check + linked key, DELETE sign-out
│   ├── push.js              # VAPID key + push subscription store
│   ├── notify.js            # scheduled reminder sender (zero-config; optional secret)
│   ├── _time.js             # server port of the timezone cycle math
│   └── _lib.js              # DB, schema bootstrap, sessions, challenges
├── package.json
└── README.md
```

## Local dev

```bash
npm install
DATABASE_URL='postgresql://...' npx vercel dev
```

Then open http://localhost:3000. Passkeys work on localhost (browsers treat it as a secure context).
