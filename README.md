# TOB AI

Khmer-first AI assistant and shared inbox for Facebook Page Messenger and Telegram Business. Staff can take over any chat.

- Status and next steps: [BUILD_STATUS.md](BUILD_STATUS.md) · Owner setup in Khmer: [docs/setup-km.md](docs/setup-km.md)
- [Providers](docs/providers.md) · [Configuration](docs/configuration.md) · [Operations and rollback](docs/operations.md) · [Security and privacy](docs/security.md) · [Testing](docs/testing.md) · [Costs](docs/costs.md) · [Meta review](docs/meta-review.md) · [Telegram onboarding](docs/telegram-onboarding.md)

## Run on a Mac

Needs Node 22+ and PostgreSQL 16+. No Docker and no cloud account.

```bash
brew install node@22 postgresql@16
```
```bash
export PATH="$(brew --prefix node@22)/bin:$(brew --prefix postgresql@16)/bin:$PATH"
```
```bash
npm ci
```
```bash
npm run db:local
```
```bash
npm run db:seed
```
```bash
npm run dev
```

Open http://localhost:5173. Verification emails appear at http://localhost:54321/dev/mail. `db:seed` prints a local demo login. `db:local` recreates the local database, so it erases local data; it refuses any non-local host. If Homebrew already runs PostgreSQL, this uses its own copy on port 54329.

Without `GEMINI_API_KEY` in `.env.local`, local replies come from a labelled rule-based engine. In staging and production there is no such fallback: without a key only verified FAQ matches are used, and everything else goes to staff.

## Layout

| Path | What |
| --- | --- |
| `packages/shared` | Event schema, Khmer text and date parsing, AI guards and engine, fictional ICON HOTEL fixtures |
| `apps/api` | Cloudflare Worker: API, webhooks, queue consumer, cron |
| `apps/web` | React app. `/demo` runs entirely in the browser with fictional data |
| `supabase/migrations` | Schema, RLS, realtime |
| `scripts` | Local stack, preflight allowlist, Telegram webhook registration, secret scan |

## How a message flows

`webhook → verify signature → find tenant → receipt + outbox (one transaction) → 200 → job → inbox → AI job (revision N) → checks → dispatch (row lock, revision N?) → provider → result`

`apps/api/src/dispatch.ts` is the only code that sends to customers. Takeover and dispatch lock the same conversation row, so one always happens fully before the other. A message found in `sending` is never sent again; it becomes `unknown` for a person to resolve.

## Free beta, no server

`npm run build:beta` writes `dist/tob-ai-beta.html`: the landing page and full demo in one file, with fictional data, no account and no network calls. Changes made in it disappear on reload.
