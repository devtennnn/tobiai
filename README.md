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

## Open registration with saved data (Cloudflare D1)

`apps/beta` is a separate Worker with its own D1 database. It reuses the web app and AI engine, with simulated customers and, since 2026-12-27, real Telegram Business chats and a receive-only Messenger connectivity check. It is a stepping stone, not the production backend, which remains Postgres/Supabase.

- Anyone can register with a display name, then sign in with a private key. Old keys and sessions remain valid. The Worker ignores any legacy BETA_INVITE_CODE secret. No email or password is stored; only a hash of the key.
- Rows are JSON per item in `entities`. Changes are written in one D1 batch guarded by a workspace version, so concurrent edits cannot overwrite each other silently.
- Limits per workspace: 200 FAQs, 200 products, 300 contacts, 100 chats, 2,000 messages.
- Telegram: only `@TOBAI_KH_bot` is accepted (`EXPECTED_BOT`). The AI never replies by itself; staff messages go out only to chats the owner marked as a consenting test account. An AI draft for a real chat is made only when staff press the button, because it sends that text to Google.
- Messenger: one Page, set by `META_PAGE_ID`. Because registration is public, a workspace only gets a claim code; the operator binds the Page: `INSERT INTO messenger_pages(page_id, id, workspace_id, status, created_at) SELECT '<META_PAGE_ID>', '<new uuid>', workspace_id, 'active', '<ISO time>' FROM messenger_claims WHERE code = '<code>'`. Before that, incoming messages are acknowledged and not stored. Replies need the secret `META_PAGE_ACCESS_TOKEN`, are written by staff, and go only to chats the owner allowed.
- Drafts: when a customer in an allowed test chat writes, the AI prepares one draft about 3 seconds after the last message. Nothing is sent until staff press Send. Take over, an outside reply, or "Staff only" mode stops it. Text from chats that are not allowed is never sent to Google automatically.
- Facebook, in two separate steps. Step 1 (Settings or the sign-in page) links or signs in a person and asks Facebook only for `public_profile`. Step 2 (Connections) reads which Pages they manage, their role on each, and what TOB AI could read or reply; it never changes the connected Page or messages anyone. No Facebook user token is stored. Closed until `FACEBOOK_LOGIN` is `on`; see `docs/facebook-login.md`.
- Voice: in allowed Messenger test chats, voice messages can be played in the inbox and Gemini turns them into text, which the draft then answers. The recording is not stored; only Meta's expiring link and the text are. Telegram voice is not covered yet.
- Gemini: 50 calls a day per workspace (`GEMINI_CALLS_PER_WORKSPACE`), 200 in total (`GEMINI_CALLS_PER_DAY`).
- `POST /api/ops/telegram` checks the bot or registers the webhook. It needs a single-use token whose SHA-256 was inserted into `ops_tokens`, so only someone with D1 write access can use it. It refuses another bot or a foreign webhook and never drops pending updates.
- Optional: `cd apps/beta && npx wrangler secret put GEMINI_API_KEY` turns on real AI, capped at 200 calls a day for the whole beta. Without it the labelled rule engine answers.

```bash
npm run dev:d1
```
```bash
npx wrangler login && npm run deploy:beta
```

Every push to the production branch set in Cloudflare Workers Builds redeploys the beta. That build token has no D1 permission, so apply new files in `apps/beta/migrations` first with `npx wrangler d1 migrations apply DB --remote`.

`deploy:beta` refuses any Worker or database other than the ones listed under `beta` in `tob-resources.json`. To move to Supabase later, see the header of `scripts/import-beta.ts`: it carries over the agent, FAQs, products and customers, not simulated chats.
