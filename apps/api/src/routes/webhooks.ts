import { Hono } from "hono";
import type { ChannelEvent } from "@tob/shared";
import { HttpError, log, type Ctx } from "../env.ts";
import type { AppEnv } from "../http.ts";
import { readLimited } from "../http.ts";
import { randomToken, safeEqual, sha256 } from "../crypto.ts";
import { metaConfigured, parseSignedRequest, parseWebhook, verifySignature, type MetaBody } from "../channels/meta.ts";
import { botId, parseBusinessUpdate, telegramConfigured, telegramDisplayName, tg, type TgConnection, type TgUpdate } from "../channels/telegram.ts";
import { audit, rateLimit, type Tx } from "../db.ts";
import { enqueue, type ConnRow } from "../conversation.ts";
import { channelSlotError } from "../quota.ts";
import { outboundAllowed } from "../dispatch.ts";

export const webhooks = new Hono<AppEnv>();

/** Receipt and job are written in one transaction: either both exist or the provider retries. */
async function accept(tx: Tx, conn: Pick<ConnRow, "id" | "workspace_id">, provider: string, scope: string, key: string, event: ChannelEvent): Promise<boolean> {
  const [r] = await tx`insert into webhook_receipts(provider, scope_id, dedupe_key, workspace_id) values (${provider}, ${scope}, ${key}, ${conn.workspace_id}) on conflict do nothing returning id`;
  if (!r) return false;
  await enqueue(tx, { kind: "channel_event", workspace_id: conn.workspace_id, ordering_key: `in:${conn.id}:${event.externalChatId}`, payload: { connection_id: conn.id, event } });
  return true;
}

webhooks.get("/meta", async (c) => {
  const q = c.req.query();
  if (!c.env.META_VERIFY_TOKEN || q["hub.mode"] !== "subscribe" || !(await safeEqual(q["hub.verify_token"] ?? "", c.env.META_VERIFY_TOKEN))) return c.text("forbidden", 403);
  return c.text((q["hub.challenge"] ?? "").slice(0, 200));
});
webhooks.post("/meta", async (c) => {
  if (!metaConfigured(c.env)) return c.text("not configured", 503);
  const raw = await readLimited(c.req.raw, 1_000_000);
  if (!(await verifySignature(c.env, raw, c.req.header("x-hub-signature-256")))) { log("warn", "webhook_bad_signature", { provider: "meta" }); return c.text("forbidden", 403); }
  let parsed: MetaBody; try { parsed = JSON.parse(new TextDecoder().decode(raw)) as MetaBody; } catch { return c.text("bad request", 400); }
  const events = await parseWebhook(c.env, parsed), ctx = c.var.ctx; let accepted = 0;
  await ctx.sql.begin(async (tx) => {
    for (const e of events) {
      const [conn] = await tx<ConnRow[]>`select * from channel_connections where provider = 'messenger' and app_id = ${c.env.META_APP_ID!} and external_id = ${e.scopeId} and status <> 'disconnected'`;
      if (!conn) { log("info", "webhook_unknown_connection", { provider: "meta" }); continue; }
      if (await accept(tx, conn, "messenger", `${c.env.META_APP_ID}:${e.scopeId}`, e.dedupeKey, e.event)) accepted++;
    }
  });
  if (accepted) await ctx.nudge();
  return c.text("EVENT_RECEIVED");
});
for (const kind of ["deauthorize", "data-deletion"] as const) webhooks.post(`/meta/${kind}`, async (c) => {
  const form = new URLSearchParams(new TextDecoder().decode(await readLimited(c.req.raw, 20_000)));
  const req = await parseSignedRequest(c.env, form.get("signed_request") ?? ""); if (!req) return c.text("forbidden", 403);
  const code = randomToken(12);
  await c.var.ctx.sql.begin(async (tx) => {
    const rows = await tx<{ id: string; workspace_id: string }[]>`update channel_connections set status = 'disconnected', is_enabled = false, automation_enabled = false, last_error = ${kind}, external_owner_id = null, updated_at = now() where provider = 'messenger' and external_owner_id = ${req.user_id} returning id, workspace_id`;
    for (const r of rows) { await tx`delete from connection_credentials where connection_id = ${r.id}`; await audit(tx, r.workspace_id, null, `meta.${kind}`, r.id); }
    if (kind === "data-deletion") await tx`insert into deletion_requests(code, provider, external_user_hash, status, completed_at) values (${code}, 'meta', ${await sha256(req.user_id)}, 'completed', now())`;
  });
  return kind === "deauthorize" ? c.json({ ok: true }) : c.json({ url: `${c.env.APP_ORIGIN}/data-deletion?code=${code}`, confirmation_code: code });
});

webhooks.post("/telegram", async (c) => {
  if (!telegramConfigured(c.env)) return c.text("not configured", 503);
  if (!(await safeEqual(c.req.header("x-telegram-bot-api-secret-token") ?? "", c.env.TELEGRAM_WEBHOOK_SECRET!))) { log("warn", "webhook_bad_signature", { provider: "telegram" }); return c.text("forbidden", 403); }
  let u: TgUpdate; try { u = JSON.parse(new TextDecoder().decode(await readLimited(c.req.raw, 1_000_000))) as TgUpdate; } catch (e) { if (e instanceof HttpError) throw e; return c.text("bad request", 400); }
  if (!Number.isSafeInteger(u.update_id)) return c.text("bad request", 400);
  const ctx = c.var.ctx, bot = botId(c.env);
  if (u.message) { await onboarding(ctx, u); return c.json({ ok: true }); }
  let queued = false;
  await ctx.sql.begin(async (tx) => {
    if (u.business_connection) {
      const [r] = await tx`insert into webhook_receipts(provider, scope_id, dedupe_key) values ('telegram', ${bot}, ${String(u.update_id)}) on conflict do nothing returning id`;
      if (r) await applyConnection(tx, bot, u.business_connection); // revocation takes effect before we acknowledge
      return;
    }
    const e = parseBusinessUpdate(u); if (!e) return;
    const [conn] = await tx<ConnRow[]>`select * from channel_connections where provider = 'telegram' and app_id = ${bot} and external_id = ${e.connectionId} and status <> 'disconnected'`;
    if (!conn) { log("info", "webhook_unknown_connection", { provider: "telegram" }); return; }
    queued = await accept(tx, conn, "telegram", bot, String(u.update_id), e.event);
  });
  if (queued) await ctx.nudge();
  return c.json({ ok: true });
});

/** Binds a business connection only when its Telegram owner was verified by the linking challenge. */
export async function applyConnection(tx: Tx, bot: string, b: TgConnection): Promise<"bound" | "pending" | string> {
  const owner = String(b.user.id), rights = b.rights ?? {};
  await tx`insert into telegram_pending_connections(bot_id, business_connection_id, telegram_user_id, payload) values (${bot}, ${b.id}, ${owner}, ${tx.json({ id: b.id, user: { id: b.user.id, first_name: b.user.first_name, username: b.user.username }, is_enabled: b.is_enabled, rights } as never)})
    on conflict (bot_id, business_connection_id) do update set payload = excluded.payload, updated_at = now() where telegram_pending_connections.telegram_user_id = excluded.telegram_user_id`;
  const [link] = await tx<{ workspace_id: string }[]>`select workspace_id from telegram_links where bot_id = ${bot} and telegram_user_id = ${owner}`;
  if (!link) return "pending";
  const [cur] = await tx<{ id: string; external_id: string; status: string }[]>`select id, external_id, status from channel_connections where workspace_id = ${link.workspace_id} and provider = 'telegram' and app_id = ${bot} and external_owner_id = ${owner} order by created_at desc limit 1 for update`;
  // A late "disabled" event for a replaced connection must not disable the current one.
  if (cur && !b.is_enabled && cur.external_id !== b.id) return "stale";
  if (!cur && !b.is_enabled) return "pending";
  if (!cur || cur.status === "disconnected") { const err = await channelSlotError(tx, link.workspace_id, "telegram"); if (err) return err; }
  const status = b.is_enabled ? "active" : "revoked";
  if (cur) await tx`update channel_connections set external_id = ${b.id}, is_enabled = ${b.is_enabled}, rights = ${tx.json(rights as never)}, status = ${status}, display_name = ${telegramDisplayName(b.user)}, last_sync_at = now(), last_error = ${b.is_enabled ? null : "connection_revoked"}, updated_at = now() where id = ${cur.id}`;
  else await tx`insert into channel_connections(workspace_id, provider, app_id, external_id, external_owner_id, display_name, is_enabled, rights, status, last_sync_at) values (${link.workspace_id}, 'telegram', ${bot}, ${b.id}, ${owner}, ${telegramDisplayName(b.user)}, true, ${tx.json(rights as never)}, 'active', now())`;
  await audit(tx, link.workspace_id, null, b.is_enabled ? "telegram.connected" : "telegram.revoked");
  return "bound";
}

/** /start <token> in a private bot chat. Replies with a code that the signed-in admin must type in the app. */
async function onboarding(ctx: Ctx, u: TgUpdate): Promise<void> {
  const m = u.message!, token = m.text?.match(/^\/start ([\w-]{20,64})$/)?.[1];
  if (!m.from || m.from.is_bot || m.chat.type !== "private" || m.chat.id !== m.from.id) return;
  const chat = String(m.chat.id), can = outboundAllowed(ctx.env, chat);
  if (!(await rateLimit(ctx.sql, `tglink:${chat}`, 10, 3600))) return;
  if (!token) return;
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
  const [ch] = await ctx.sql<{ name: string }[]>`update telegram_link_challenges t set telegram_user_id = ${chat}, private_chat_id = ${chat}, telegram_name = ${telegramDisplayName(m.from)}, code_hash = ${await sha256(`${token}:${code}`)}
    from workspaces w where w.id = t.workspace_id and t.token_hash = ${await sha256(token)} and t.bot_id = ${botId(ctx.env)} and t.used_at is null and t.telegram_user_id is null and t.expires_at > now() returning w.name`;
  if (!can) { log("warn", "telegram_link_reply_blocked", { reason: "outbound_disabled" }); return; }
  const text = ch ? `TOB AI: កូដភ្ជាប់ទៅ «${ch.name}» គឺ ${code}\nបញ្ចូលកូដនេះក្នុង TOB AI។ បើអ្នកមិនបានស្នើ សូមកុំឱ្យកូដទៅអ្នកណា។\n\nLinking code for "${ch.name}": ${code}. Only type it in your own TOB AI account. Never share it.` : "តំណភ្ជាប់ផុតកំណត់។ សូមបង្កើតថ្មីក្នុង TOB AI។ / This link has expired. Create a new one in TOB AI.";
  await tg(ctx.env, ctx.fetch, "sendMessage", { chat_id: m.chat.id, text }).catch(() => log("warn", "telegram_link_reply_failed"));
}
