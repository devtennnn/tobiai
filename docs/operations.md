# Operations

## First deployment (staging; repeat separately for production)

1. Create **new** resources: a Supabase project, Hyperdrive config, two queues, an R2 bucket and a hostname. Do not reuse anything from another app.
2. In Hyperdrive use Supabase's **direct** connection string and **disable query caching** (dashboard toggle or `--caching-disabled`). Caching would serve stale permissions and quotas.
3. Put the ids in `apps/api/wrangler.jsonc` and the same ids in `tob-resources.json`.
4. Supabase → Authentication: keep "Confirm email" on, minimum password 8, Site URL = your origin, redirect URLs = `<origin>/**`. Set up your own SMTP sender; the built-in one is only for testing.
5. Supabase → Realtime settings: turn off public access so only private channels work.

```bash
npm run preflight -- staging
```
```bash
npx supabase link --project-ref YOUR_STAGING_REF
```
```bash
npx supabase db push --dry-run
```
```bash
npx supabase db push
```
```bash
npm run build -w apps/web -- --mode staging && npm run check:secrets
```
```bash
cd apps/api && npx wrangler deploy --env staging
```

Then open `<origin>/health`: it must return `{"ok":true}`.

Create queues with `npx wrangler queues create tob-ai-staging-jobs` and `... tob-ai-staging-dlq`; the bucket with `npx wrangler r2 bucket create tob-ai-staging-media`. These may need a paid Cloudflare plan or a payment method; check the price shown before agreeing. A cron runs every minute and Hyperdrive is limited to 100,000 queries a day on the free plan, so plan for Workers Paid in production.

## Watch

- `/health` returns 503 when the database is unreachable or jobs wait longer than 5 minutes. Point an uptime monitor at it.
- `ALERT_WEBHOOK_URL` gets a message when jobs die or lag. Logs are JSON with ids and codes only: `job_dead`, `send_unknown`, `send_failed`, `queue_unhealthy`, `webhook_bad_signature`.
- Failed jobs are listed at `/platform` with a retry button. Retrying cannot resend a customer message whose outcome is unknown.

## Emergency stop

Set `OUTBOUND_MODE` to `off` and deploy. Inbox, webhooks and drafts keep working; nothing is sent.

## Rollback

```bash
cd apps/api && npx wrangler deployments list --env production
```
```bash
npx wrangler rollback VERSION_ID --env production
```

Worker rollback does not touch the database. Migrations are forward-only: write a new migration that restores the old shape. Before any migration that drops or rewrites data, take a backup and make the previous Worker version work with the new schema first.

## Backup and restore

Turn on Supabase daily backups or PITR (plan dependent). Before risky changes also take a dump to an encrypted disk:

```bash
npx supabase db dump --linked -f backup-schema.sql
```
```bash
npx supabase db dump --linked --data-only -f backup-data.sql
```

Practise restoring into a **new** project, never over production. Encrypted Page tokens are useless without `CREDENTIAL_KEYS`, so keep that value in your password manager. R2 photos are not in database backups.

## Rotate keys

- `CREDENTIAL_KEYS`: add `"2"` and keep `"1"`. New tokens use 2; old ones still open. Remove 1 after every Page has reconnected (`select key_version, count(*) from connection_credentials group by 1`).
- Telegram secret: update the Worker secret, then immediately run `scripts/telegram-webhook.ts staging --apply`.
- Meta app secret: reset it in the Meta dashboard, then update the Worker secret at once.
