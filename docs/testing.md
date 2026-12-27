# Testing evidence

Run on 2026-12-27 in a Linux container with PostgreSQL 16 and Chromium.

| Command | Covers |
| --- | --- |
| `npm run typecheck` | strict TypeScript in all packages |
| `npm test` | engine, guards, dates, preflight, encryption, Gemini adapter; RLS and API isolation with two businesses; signed webhooks, retries, takeover, windows, quotas, billing |
| `npm run test:e2e` | sign-up, email check, onboarding, refresh, photo, webhook to draft, takeover, offline, sign-out, password reset; demo booking; 18 pages at 375, 390, 430, 768, 1440 px |
| `npm run build` then `npm run check:secrets` | production build, no secret in the browser bundle |

Critical safeguards were also removed one at a time to confirm that a test fails: signature check, reply window, quota lock, RLS policy, duplicate receipts, ambiguous-timeout handling, takeover (three separate layers).

**Not covered:** real Meta, Telegram or Gemini; a real Supabase project (tests use a small stand-in for Auth and Realtime); Safari on iPhone or Mac (only Chromium was available); comparison with the original UI (not supplied); load testing.

## Live acceptance (after setup, one consenting tester per channel)

Record date, tester, result and a screenshot without personal data.

| # | Step | Messenger | Telegram |
| --- | --- | --- | --- |
| 1 | Tester writes; message appears in the right inbox | ☐ | ☐ |
| 2 | Staff approve one draft; tester receives it in the same chat | ☐ | ☐ |
| 3 | Take over; tester writes; no AI answer | ☐ | ☐ |
| 4 | Resume; tester writes; AI drafts again | ☐ | ☐ |
| 5 | Same webhook replayed: no duplicate | ☐ | ☐ |
| 6 | Disconnect; tester writes; nothing arrives; other workspace unaffected | ☐ | ☐ |
| 7 | iPhone Safari and Mac Safari: sign in, inbox, send | ☐ | ☐ |
