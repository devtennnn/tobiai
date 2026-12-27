# Operating cost

**Measured on the beta, 2026-12-27** (small fictional knowledge base): about 520 to 630 input and 55 to 200 output tokens per reply, 0.5 to 3 seconds. At the listed prices that is roughly $0.0002 to $0.0005 per reply; the beta key is meant to stay on Google's free tier. Real usage appears in Billing and the `ai_calls` table.

**Assumption, not a quote:** `gemini-3.1-flash-lite` at $0.25 input and $1.50 output per million tokens (search result, 2026-12-27; confirm on the live page), 1,500 input and 120 output tokens per reply:

`1500 × 0.25/1M + 120 × 1.50/1M ≈ $0.00056 per reply`

| Plan | Price | AI replies | Estimated AI cost if fully used |
| --- | ---: | ---: | ---: |
| AI Receptionist | $15 | 1,500 | $0.83 |
| AI Sales Agent | $29 | 5,000 | $2.78 |
| AI Sales Team | $59 | 12,000 | $6.66 |

Khmer uses more tokens than English, so actual cost may be two or three times higher. Drafts and Playground add calls and have daily limits. Each workspace has a 24-hour spend limit (default $1).

Fixed: Cloudflare Workers Paid from $5 a month ([pricing](https://developers.cloudflare.com/workers/platform/pricing/)); a Supabase paid plan for backups and no pausing (check current price); a domain; an SMTP sender. Not included: payment fees, tax, staff time.
