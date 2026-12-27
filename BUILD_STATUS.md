# Build status (2026-12-27)

Branch `devtennnn/kind-hamilton-b56l7z`. No production deployment. No provider, customer or KHGRAM resource was touched.

| Feature | State |
| --- | --- |
| Schema, RLS, two-tenant isolation | Implemented and locally tested |
| Sign-up, email check, reset, roles, invitations | Implemented and locally tested against an Auth stand-in; not yet on real Supabase. No Google/Facebook sign-in |
| Realtime inbox | Implemented; polling tested. Supabase Realtime path awaiting a real project |
| Landing, demo, 12 workspace pages, onboarding, Khmer/English | Implemented and locally tested in Chromium. **Original UI not matched yet**: the zip was not supplied, the robot is a placeholder, old hash-link names are best guesses |
| Free beta on Cloudflare D1 (`apps/beta`) | **Live and checked** at https://tob-ai-beta.limchilong-kh.workers.dev (2026-12-27): join, save, reload, draft, send in a simulated chat, sign in on a second device. Simulated customers; replies by Gemini, with the rule engine after 200 calls a day |
| Safari on iPhone and Mac | Not tested |
| Knowledge, agent settings, Playground, guards | Implemented and locally tested with the rule engine |
| Gemini replies | **Verified live** on the beta with `gemini-3.1-flash-lite` (2026-12-27): the five ICON HOTEL cases plus English, Khmer-Latin, negotiation and prompt-injection questions. Conversation summaries: tested with stubs only |
| Messenger | **Beta, verified live 2026-12-27** with the owner's own test account on one Page: a real message reached the inbox and a staff reply reached Messenger. Still to check live: a message after the app-secret reset, receipts and outside replies (webhook fields `message_deliveries`, `message_reads`, `message_echoes`), takeover, disconnect. Automatic replies are not built into the beta. Outside customers need Meta App Review |
| Telegram Business | **Paused by the owner** (needs a paid Telegram plan). **Beta:** bot `@TOBAI_KH_bot` verified, webhook registered 2026-12-27, wrong secrets refused. Account linking and a real message are **not tested yet**. Automatic replies are not built into the beta. Postgres version: tested with fixtures |
| Products, photos, orders, bookings, analytics | Implemented and locally tested |
| Quotas, trial, KHQR invoices | Implemented and locally tested; purchase disabled until merchant details exist |
| Terms and privacy | Draft text; needs business details and legal review |
| Voice, images, comment replies, attachment viewing | Not built; attachments go to staff and are listed by type |
| Invitation emails | Not built; the admin copies a link |

Evidence: 69 unit/database/integration tests, 441 browser checks, type check, build, secret scan, dependency audit. Worker started in `workerd` with PostgreSQL. Details: [docs/testing.md](docs/testing.md).

## Blockers (owner)

1. `TOB-AI-UI.zip` missing.
2. No Supabase, Cloudflare, Gemini, Meta or Telegram resources for TOB AI. Steps: [docs/setup-km.md](docs/setup-km.md).
3. Unverified provider rules are marked in [docs/providers.md](docs/providers.md).

## Next commands

```bash
npm ci && npm run db:local && npm test && npm run test:e2e
```

1. Zip arrives: unpack to `ui-reference/`, capture baselines, replace `apps/web/public/robot.svg`, adjust `apps/web/src/styles.css` and `ALIAS` in `App.tsx`.
2. Resources exist: fill `apps/api/wrangler.jsonc` and `tob-resources.json`, then `npm run preflight -- staging` and [docs/operations.md](docs/operations.md).
3. Gemini key exists: `npx tsx scripts/check-gemini.ts`.
4. Testers named: `OUTBOUND_MODE=allowlist`, then the live table in `docs/testing.md`.
