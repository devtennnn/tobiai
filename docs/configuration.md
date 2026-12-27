# Configuration matrix

"Secret" values are set with `npx wrangler secret put NAME --env staging` (hidden prompt) from `apps/api`. Never put them in files, chat or Git.

| Name | Where | Secret | Needed for |
| --- | --- | --- | --- |
| `APP_ENV`, `APP_ORIGIN`, `SUPABASE_URL` | `wrangler.jsonc` | no | everything |
| `HYPERDRIVE` | `wrangler.jsonc` (id) | id only | database |
| `JOBS`, `MEDIA` | `wrangler.jsonc` | no | queue wake-ups, photos |
| `CREDENTIAL_KEYS` | secret | **yes** | encrypting Page tokens: `{"1":"<32 random bytes, base64>"}` |
| `MEDIA_SIGNING_KEY` | secret | **yes** | short-lived photo links |
| `GEMINI_API_KEY` | secret | **yes** | AI replies |
| `GEMINI_MODEL`, `GEMINI_*_USD_PER_M` | vars | no | model choice, cost log |
| `META_APP_ID`, `META_CONFIG_ID` | secret or var | no | Facebook login |
| `META_APP_SECRET`, `META_VERIFY_TOKEN` | secret | **yes** | signatures, webhook challenge |
| `META_GRAPH_VERSION` | vars | no | `v27.0` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | secret | **yes** | Telegram |
| `TELEGRAM_BOT_USERNAME` | secret or var | no | linking |
| `OUTBOUND_MODE` | vars | no | `off` (default), `allowlist`, `live` |
| `OUTBOUND_ALLOWLIST` | secret | personal ids | provider chat ids of consenting testers |
| `PLATFORM_ADMIN_USER_IDS` | secret or var | no | who may open `/platform` |
| `ALERT_WEBHOOK_URL` | secret | **yes** | queue alerts |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | `apps/web/.env.<mode>.local` at build time | public | sign-in, realtime |

Business details, KHQR merchant and plan prices are edited at `/platform`, stored in Postgres and audited.
