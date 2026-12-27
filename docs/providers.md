# Provider rules used by TOB AI

Checked **2026-12-27**. "Read" means the official page itself was read. "Search only" means only a search summary of the official page was available, so confirm it before going live.

## Meta: Graph API v27.0

| Rule | How TOB AI applies it | Evidence |
| --- | --- | --- |
| Current version v27.0 | `META_GRAPH_VERSION`; every call is versioned | Read: examples in [send messages](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages.md); release date 2026-11-04 search only |
| Standard window is 24 hours for most actions, up to 7 days after an ad click | Always 24 hours minus 1 minute, from Meta's own timestamp. The longer ad window is deliberately not used | Read: [send messages](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages.md) |
| Message tags and other out-of-window routes | Not used. Sending is disabled outside the window | Read: same page |
| Disclose automation where law requires it, recommended everywhere | First automatic reply, and the first after a human reply, starts with "🤖 … ជំនួយការស្វ័យប្រវត្តិ" | Read: same page |
| Permissions: `pages_messaging`, `pages_show_list`, `pages_manage_metadata`, with `business_management` as a dependency. `pages_read_engagement` is also listed | Requests the first four | Read: [overview](https://developers.facebook.com/documentation/business-messaging/messenger-platform/overview.md) |
| Person connecting needs MESSAGING and MODERATE Page tasks | Other Pages are not offered | Read: overview |
| Standard Access covers people with a role on the app or Page; others need Advanced Access, App Review and Business Verification | Landing page says "awaiting Meta review" | Read: overview |
| `X-Hub-Signature-256` over the raw escaped payload; retries, possible disorder, unsubscribed after 1 hour of failures | Raw bytes are verified; receipts dedupe; newest message by timestamp is answered; `/health` must be monitored | Read: [webhooks](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks.md) |
| Error codes 190, 10, 200, 4, 17, 32, 613, subcode 2018278 | Mapped in `channels/meta.ts` | **Not verified** on a current page; unknown codes fail safely |
| Exact rate limits | Not hard-coded; throttling errors back off | **Not verified** |
| Comment and private replies | **Not built.** Separate later phase | n/a |

## Telegram: Bot API 10.5 (2026-11-22)

| Rule | How TOB AI applies it | Evidence |
| --- | --- | --- |
| Bot needs Secretary Mode; `getMe.can_connect_to_business` | Checked by the webhook script | Read: [features](https://core.telegram.org/bots/features#business-bots), [API](https://core.telegram.org/bots/api#user) |
| `rights.can_reply`: private chats with an incoming message in the last 24 hours | Window enforced; `getBusinessConnection` is called before every send | Read: [BusinessBotRights](https://core.telegram.org/bots/api#businessbotrights) |
| `sendMessage` with `business_connection_id` and `chat_id` | `channels/telegram.ts` | Read: [sendMessage](https://core.telegram.org/bots/api#sendmessage) |
| `sender_business_bot` marks our own messages | Never triggers the AI | Read: [Message](https://core.telegram.org/bots/api#message) |
| Bots talking to bots can loop | Messages from bots never trigger the AI | Read: features page |
| `secret_token`, 1 to 256 of `A-Z a-z 0-9 _ -` | 32 or more required | Read: [setWebhook](https://core.telegram.org/bots/api#setwebhook) |
| Which accounts may connect a bot (Premium or not) | Not assumed; onboarding tells the owner to check their Telegram app | **Not verified** |

## Google Gemini

| Rule | How TOB AI applies it | Evidence |
| --- | --- | --- |
| `gemini-3.1-flash-lite`, stable, $0.25 in / $1.50 out per million tokens; `gemini-3.5-flash-lite` is $0.30 / $2.50 | Default model and cost variables | Search only: [pricing](https://ai.google.dev/gemini-api/docs/pricing) |
| `generateContent` is documented as "Legacy" beside a newer Interactions API | Used behind an adapter, so it can be swapped in one file | Search only: [structured output](https://ai.google.dev/gemini-api/docs/generate-content/structured-output) |
| `responseMimeType` with `responseJsonSchema` | Used, and the server validates the output again | Confirmed by live calls on 2026-12-27 |

The Gemini documentation now redirects to `aistudio.google.com`, which this build session could not open. Run `npx tsx scripts/check-gemini.ts` with a real key: it proves model, schema and Khmer quality in one step.

## Cloudflare and Supabase

- Hyperdrive supports transaction-level advisory locks but not session-level ones, and must be used with caching disabled here. Read: [how Hyperdrive works](https://developers.cloudflare.com/hyperdrive/concepts/how-hyperdrive-works/).
- Private Broadcast is authorized by RLS on `realtime.messages`; `realtime.send(payload, event, topic, private)`. JWTs are verified through `/auth/v1/.well-known/jwks.json`. Read through Supabase's documentation search.
