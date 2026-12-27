import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { HttpError, log } from "../env.ts";
import { body, found, limit, member, uuidParam, type AppEnv } from "../http.ts";
import { asUser, audit } from "../db.ts";
import { open, randomToken, seal, sha256 } from "../crypto.ts";
import { exchangeCode, metaConfigured, oauthUrl, pageStatus, subscribePage, unsubscribePage, type EligiblePage } from "../channels/meta.ts";
import { botId, telegramConfigured, tg, type TgConnection } from "../channels/telegram.ts";
import { accessToken, credentialAad, refreshTelegram } from "../dispatch.ts";
import { channelSlotError } from "../quota.ts";
import { applyConnection } from "./webhooks.ts";
import type { ConnRow } from "../conversation.ts";

export const connections = new Hono<AppEnv>();
const notDemo = async (c: { var: AppEnv["Variables"] }) => { const [w] = await c.var.ctx.sql`select is_demo from workspaces where id = ${c.var.ws}`; if (w!.is_demo) throw new HttpError(403, "demo_workspace"); };

connections.get("/w/:ws/connections", member(), async (c) => {
  const rows = await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select id, provider, display_name, status, automation_enabled, is_enabled, rights, last_inbound_at, last_sync_at, last_error, created_at from channel_connections where workspace_id = ${c.var.ws} and status <> 'disconnected' order by created_at`);
  return c.json({ connections: rows, available: { messenger: metaConfigured(c.env), telegram: telegramConfigured(c.env) }, outbound: c.env.OUTBOUND_MODE === "live" ? "live" : c.env.OUTBOUND_MODE === "allowlist" ? "allowlist" : "off" });
});

// ── Facebook Page ────────────────────────────────────────────────────────────
connections.post("/w/:ws/connections/meta/start", member("admin"), async (c) => {
  await notDemo(c); if (!metaConfigured(c.env)) throw new HttpError(503, "provider_not_configured"); await limit(c, "oauth", 10, 3600);
  const state = randomToken(), browser = randomToken();
  await c.var.ctx.sql`insert into oauth_states(state_hash, workspace_id, user_id, browser_hash, expires_at) values (${await sha256(state)}, ${c.var.ws}, ${c.var.userId}, ${await sha256(browser)}, now() + interval '10 minutes')`;
  setCookie(c, "tob_oauth", browser, { httpOnly: true, secure: c.env.APP_ENV !== "local", sameSite: "Lax", path: "/api/oauth", maxAge: 600 });
  return c.json({ url: oauthUrl(c.env, state) });
});
/** Facebook redirects the browser here, so identity comes from the single-use state plus the browser cookie. */
connections.get("/oauth/meta/callback", async (c) => {
  const back = (q: string) => c.redirect(`${c.env.APP_ORIGIN}/app/connections?${q}`), { state = "", code = "" } = c.req.query(), { sql } = c.var.ctx;
  const browser = getCookie(c, "tob_oauth") ?? ""; deleteCookie(c, "tob_oauth", { path: "/api/oauth" });
  const hash = await sha256(state);
  const [s] = await sql<{ workspace_id: string; user_id: string }[]>`update oauth_states set used_at = now() where state_hash = ${hash} and browser_hash = ${await sha256(browser)} and used_at is null and expires_at > now() returning workspace_id, user_id`;
  if (!s) return back("meta_error=invalid_state");
  if (!code) return back("meta_error=cancelled");
  const [m] = await sql`select 1 from memberships where workspace_id = ${s.workspace_id} and user_id = ${s.user_id} and role in ('owner','admin')`; if (!m) return back("meta_error=role_required");
  try {
    const r = await exchangeCode(c.env, c.var.ctx.fetch, code);
    const sealed = await seal(c.env.CREDENTIAL_KEYS, JSON.stringify(r), `oauth:${hash}`);
    await sql`update oauth_states set pages_ciphertext = ${sealed.ciphertext}, pages_iv = ${sealed.iv}, pages_key_version = ${sealed.key_version} where state_hash = ${hash}`;
    return back(`meta_select=${hash}`); // an id, useless without the same signed-in admin
  } catch (e) { log("warn", "meta_oauth_failed", { code: e instanceof Error ? e.message.slice(0, 60) : "error" }); return back("meta_error=exchange_failed"); }
});
async function selection(c: { env: AppEnv["Bindings"]; var: AppEnv["Variables"] }, id: string) {
  const [s] = await c.var.ctx.sql<{ pages_ciphertext: string; pages_iv: string; pages_key_version: number }[]>`select pages_ciphertext, pages_iv, pages_key_version from oauth_states where state_hash = ${id} and workspace_id = ${c.var.ws} and user_id = ${c.var.userId} and pages_ciphertext is not null and expires_at > now() - interval '10 minutes'`;
  if (!s) throw new HttpError(404, "selection_expired");
  return JSON.parse(await open(c.env.CREDENTIAL_KEYS, { ciphertext: s.pages_ciphertext, iv: s.pages_iv, key_version: s.pages_key_version }, `oauth:${id}`)) as { userId: string; pages: EligiblePage[] };
}
connections.get("/w/:ws/connections/meta/pages/:sel", member("admin"), async (c) => c.json({ pages: (await selection(c, c.req.param("sel"))).pages.map((p) => ({ id: p.id, name: p.name })) }));
connections.post("/w/:ws/connections/meta/select", member("admin"), async (c) => {
  await notDemo(c); const b = await body(c, z.object({ selection: z.string().length(64), page_id: z.string().max(40) })), sel = await selection(c, b.selection);
  const page = found(sel.pages.find((p) => p.id === b.page_id)), { sql } = c.var.ctx, app = c.env.META_APP_ID!;
  const id = await sql.begin(async (tx) => {
    const [taken] = await tx<{ workspace_id: string }[]>`select workspace_id from channel_connections where provider = 'messenger' and app_id = ${app} and external_id = ${page.id} and status <> 'disconnected' for update`;
    if (taken && taken.workspace_id !== c.var.ws) throw new HttpError(409, "page_already_claimed");
    const [cur] = await tx<{ id: string; status: string }[]>`select id, status from channel_connections where workspace_id = ${c.var.ws} and provider = 'messenger' and app_id = ${app} and external_id = ${page.id} order by created_at desc limit 1 for update`;
    if (!cur || cur.status === "disconnected") { const err = await channelSlotError(tx, c.var.ws, "messenger"); if (err) throw new HttpError(409, err); }
    const [row] = cur ? await tx<{ id: string }[]>`update channel_connections set status = 'error', last_error = 'subscribing', is_enabled = true, display_name = ${page.name}, external_owner_id = ${sel.userId}, updated_at = now() where id = ${cur.id} returning id`
      : await tx<{ id: string }[]>`insert into channel_connections(workspace_id, provider, app_id, external_id, external_owner_id, display_name, status, last_error) values (${c.var.ws}, 'messenger', ${app}, ${page.id}, ${sel.userId}, ${page.name}, 'error', 'subscribing') returning id`;
    const s = await seal(c.env.CREDENTIAL_KEYS, page.access_token, credentialAad(row!.id));
    await tx`insert into connection_credentials(connection_id, ciphertext, iv, key_version) values (${row!.id}, ${s.ciphertext}, ${s.iv}, ${s.key_version}) on conflict (connection_id) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, key_version = excluded.key_version, updated_at = now()`;
    await tx`update oauth_states set pages_ciphertext = null, pages_iv = null where state_hash = ${b.selection}`;
    await audit(tx, c.var.ws, c.var.userId, "meta.page_selected", row!.id);
    return row!.id;
  });
  const ok = await subscribePage(c.env, c.var.ctx.fetch, page.id, page.access_token).catch(() => false);
  await sql`update channel_connections set status = ${ok ? "active" : "error"}, last_error = ${ok ? null : "webhook_subscription_failed"}, last_sync_at = now() where id = ${id}`;
  return c.json({ id, active: ok });
});

// ── Telegram Business ────────────────────────────────────────────────────────
connections.post("/w/:ws/connections/telegram/start", member("admin"), async (c) => {
  await notDemo(c); if (!telegramConfigured(c.env)) throw new HttpError(503, "provider_not_configured"); await limit(c, "tglink", 10, 3600);
  const token = randomToken(24);
  await c.var.ctx.sql`insert into telegram_link_challenges(token_hash, workspace_id, user_id, bot_id, expires_at) values (${await sha256(token)}, ${c.var.ws}, ${c.var.userId}, ${botId(c.env)}, now() + interval '15 minutes')`;
  return c.json({ url: `https://t.me/${c.env.TELEGRAM_BOT_USERNAME}?start=${token}`, token, bot_username: c.env.TELEGRAM_BOT_USERNAME, expires_in: 900 });
});
connections.post("/w/:ws/connections/telegram/confirm", member("admin"), async (c) => {
  await notDemo(c); await limit(c, "tgconfirm", 20, 3600);
  const b = await body(c, z.object({ token: z.string().max(64), code: z.string().regex(/^\d{6}$/) })), bot = botId(c.env), h = await sha256(b.token), code = await sha256(`${b.token}:${b.code}`);
  type R = { error: string } | { state: string };
  const r = await c.var.ctx.sql.begin(async (tx): Promise<R> => {
    const [t] = await tx<{ telegram_user_id: string; private_chat_id: string; code_hash: string | null; attempts: number }[]>`update telegram_link_challenges set attempts = attempts + 1 where token_hash = ${h} and workspace_id = ${c.var.ws} and user_id = ${c.var.userId} and used_at is null and expires_at > now() returning *`;
    if (!t) return { error: "link_expired" }; if (!t.code_hash) return { error: "telegram_not_opened" };
    if (t.attempts > 5) return { error: "link_expired" }; if (t.code_hash !== code) return { error: "wrong_code" };
    const [other] = await tx`select 1 from telegram_links l join channel_connections cc on cc.workspace_id = l.workspace_id and cc.external_owner_id = l.telegram_user_id and cc.provider = 'telegram' and cc.status <> 'disconnected' where l.bot_id = ${bot} and l.telegram_user_id = ${t.telegram_user_id} and l.workspace_id <> ${c.var.ws}`;
    if (other) return { error: "telegram_already_claimed" };
    await tx`update telegram_link_challenges set used_at = now() where token_hash = ${h}`;
    await tx`insert into telegram_links(bot_id, telegram_user_id, workspace_id, user_id, private_chat_id) values (${bot}, ${t.telegram_user_id}, ${c.var.ws}, ${c.var.userId}, ${t.private_chat_id}) on conflict (bot_id, telegram_user_id) do update set workspace_id = excluded.workspace_id, user_id = excluded.user_id, private_chat_id = excluded.private_chat_id, verified_at = now()`;
    await audit(tx, c.var.ws, c.var.userId, "telegram.linked");
    // The owner may have enabled the bot in Telegram before linking.
    const [p] = await tx<{ payload: TgConnection }[]>`select payload from telegram_pending_connections where bot_id = ${bot} and telegram_user_id = ${t.telegram_user_id} and (payload->>'is_enabled')::boolean order by updated_at desc limit 1`;
    return { state: p ? await applyConnection(tx, bot, p.payload) : "pending" };
  });
  if ("error" in r) throw new HttpError(r.error === "telegram_already_claimed" ? 409 : 422, r.error);
  return c.json(r);
});

// ── Shared controls ──────────────────────────────────────────────────────────
const load = async (c: { var: AppEnv["Variables"] }, id: string) => found((await c.var.ctx.sql<ConnRow[]>`select * from channel_connections where id = ${id} and workspace_id = ${c.var.ws} and status <> 'disconnected'`)[0]);
connections.patch("/w/:ws/connections/:id", member("admin"), async (c) => {
  await notDemo(c);
  const b = await body(c, z.object({ enabled: z.boolean().optional(), automation_enabled: z.boolean().optional() })), conn = await load(c, uuidParam(c));
  if (b.enabled && !["disabled", "active"].includes(conn.status)) throw new HttpError(409, "reconnect_required");
  await c.var.ctx.sql.begin(async (tx) => {
    if (b.enabled !== undefined) await tx`update channel_connections set status = ${b.enabled ? "active" : "disabled"}, updated_at = now() where id = ${conn.id}`;
    if (b.automation_enabled !== undefined) await tx`update channel_connections set automation_enabled = ${b.automation_enabled}, updated_at = now() where id = ${conn.id}`;
    await audit(tx, c.var.ws, c.var.userId, "connection.updated", conn.id, b);
  });
  return c.json({ ok: true });
});
connections.post("/w/:ws/connections/:id/check", member("admin"), async (c) => {
  await limit(c, "check", 20, 600); const conn = await load(c, uuidParam(c)), { sql } = c.var.ctx;
  if (conn.provider === "telegram") {
    if (!telegramConfigured(c.env)) throw new HttpError(503, "provider_not_configured");
    const state = await refreshTelegram(c.var.ctx, conn), hook = await tg<{ url: string; pending_update_count: number; last_error_message?: string }>(c.env, c.var.ctx.fetch, "getWebhookInfo").catch(() => null);
    return c.json({ ok: state === "ok", state, webhook_ok: hook?.data.result?.url === `${c.env.APP_ORIGIN}/webhooks/telegram`, pending_updates: hook?.data.result?.pending_update_count ?? null });
  }
  if (!metaConfigured(c.env)) throw new HttpError(503, "provider_not_configured");
  const token = await accessToken(c.var.ctx, conn.id); if (!token) return c.json({ ok: false, state: "credentials_unavailable" });
  const s = await pageStatus(c.env, c.var.ctx.fetch, conn.external_id, token).catch(() => null); if (!s) throw new HttpError(502, "provider_unreachable");
  if (s.ok) await sql`update channel_connections set last_sync_at = now(), last_error = null, status = case when status = 'error' then 'active' else status end where id = ${conn.id}`;
  else await sql`update channel_connections set status = 'error', last_error = ${s.code ?? "webhook_not_subscribed"} where id = ${conn.id} and status = 'active'`;
  return c.json({ ok: s.ok, state: s.code ?? (s.ok ? "ok" : "webhook_not_subscribed"), missing: s.missing });
});
connections.delete("/w/:ws/connections/:id", member("admin"), async (c) => {
  const conn = await load(c, uuidParam(c)); let remote = conn.provider === "telegram" ? "remove_in_telegram" : "ok";
  if (conn.provider === "messenger" && metaConfigured(c.env)) { const t = await accessToken(c.var.ctx, conn.id).catch(() => null); if (!t || !(await unsubscribePage(c.env, c.var.ctx.fetch, conn.external_id, t).catch(() => false))) remote = "unsubscribe_failed"; }
  await c.var.ctx.sql.begin(async (tx) => { // scoped to this row: the shared bot webhook and other tenants are untouched
    await tx`update channel_connections set status = 'disconnected', is_enabled = false, automation_enabled = false, updated_at = now() where id = ${conn.id}`;
    await tx`delete from connection_credentials where connection_id = ${conn.id}`;
    if (conn.provider === "telegram") await tx`delete from telegram_links where workspace_id = ${c.var.ws} and telegram_user_id = ${conn.external_owner_id}`;
    await audit(tx, c.var.ws, c.var.userId, "connection.disconnected", conn.id);
  });
  return c.json({ ok: true, remote });
});
