# Security and privacy

**Tenant isolation.** Three independent layers: membership is checked on every request; reads run as the `authenticated` role under RLS; composite foreign keys stop rows pointing across tenants. Browser roles have no write grants at all. Realtime topics are private, limited to members, and carry only a table name and conversation id.

**Secrets.** Provider keys live in Worker secrets. Page tokens use AES-256-GCM with key versions, bound to their connection row. `npm run check:secrets` scans the bundle and repository. Telegram requires the bot token in its API URL, so that URL is never logged.

**Webhooks.** Meta: HMAC-SHA256 over the raw body before parsing. Telegram: secret header. Constant-time comparison, 1 MB limit. Unknown Pages or connections are acknowledged and dropped without storing content.

**OAuth and linking.** Facebook state is random, single-use, 10 minutes, tied to workspace, admin and browser cookie. Telegram linking needs a single-use link opened in the owner's Telegram **and** a 6-digit code typed back by the signed-in admin.

**Sessions.** Tokens travel in the Authorization header, not cookies, plus an Origin check, so CSRF does not apply. They are kept in browser storage by supabase-js; the CSP blocks third-party scripts. React escapes all content.

**What goes to Google Gemini.** The current message, up to 10 recent messages of that chat, the assistant's settings, matching approved FAQs, products and business facts, and an unfinished booking's details. Not sent: profile names, stored phones or emails, internal notes, provider ids, attachments. A customer may type personal details into a message; those are included. Use a paid Gemini tier and read its data terms before going live. Summaries send up to 40 messages and only run when staff press the button.

**AI limits.** The model has no tools. The server checks every reply: prices must match cited facts; availability, confirmation, payment, discount, unknown links and phone numbers are rejected. Payment, complaints, negotiation, confirmation and requests for a person are caught before the model is called.

**Retention.** Messages: per business, 30 to 1825 days, default 365. Webhook receipts: 14 days, without content. Finished job content: 1 hour. Deleted customers cascade to their chats. A business is deleted 7 days after the owner confirms. Database backups keep copies until they expire.

**Known limits.** Rate limiting is per signed-in user; add Cloudflare rate-limiting rules for anonymous traffic. No malware scan on staff photo uploads (type and size are checked). No independent penetration test has been done.
