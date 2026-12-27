/** Telegram Business on D1. Nothing here answers customers by itself: every customer message is sent by a person pressing Send. */
import { transcribe } from "./voice.ts";
import type { Context } from "hono";
import { z } from "zod";
import { SandboxError } from "@tob/shared";
import { randomToken, safeEqual, sha256 } from "../../api/src/crypto.ts";
import type { Env as ApiEnv } from "../../api/src/env.ts";
import { getBusinessConnection, parseBusinessUpdate, telegramDisplayName, telegramSend, TELEGRAM_UPDATES, tg, type TgConnection, type TgUpdate } from "../../api/src/channels/telegram.ts";
import { applyEvent, fail, log, mutate, now, sendOnce, type Live } from "./channel.ts";
import { inspect, messengerConfigured, messengerStatus } from "./messenger.ts";
import { load } from "./store.ts";
import type { App, Env } from "./index.ts";

/** The only bot this deployment may use. A token for any other bot is refused. */
export const EXPECTED_BOT = "TOBAI_KH_bot";
export const username = (e: Env) => (e.TELEGRAM_BOT_USERNAME ?? "").trim().replace(/^@/, "");
export const configured = (e: Env) => !!(e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_WEBHOOK_SECRET && username(e).toLowerCase() === EXPECTED_BOT.toLowerCase());
const api = (e: Env) => ({ TELEGRAM_BOT_TOKEN: e.TELEGRAM_BOT_TOKEN }) as ApiEnv, f: typeof fetch = (i, o) => fetch(i, o);
export interface Conn { id: string; workspace_id: string; owner_id: string; business_connection_id: string; display_name: string; status: string; is_enabled: number; can_reply: number; last_inbound_at: string | null; last_sync_at: string | null; last_error: string | null; created_at: string }
export const connectionFor = (db: D1Database, ws: string) => db.prepare("SELECT * FROM telegram_connections WHERE workspace_id = ? AND status <> 'disconnected'").bind(ws).first<Conn>();

export const telegramLive = (c: Conn | null): Live | null => c && { id: c.id, active: c.status === "active" && !!c.is_enabled, can_reply: !!c.can_reply };
const seen = (db: D1Database, id: number) => db.prepare("INSERT INTO telegram_updates(update_id, received_at) VALUES (?,?)").bind(id, now());
const isReplay = (e: unknown) => /UNIQUE constraint failed: telegram_updates/.test(String(e));
export async function webhook(c: Context<App>): Promise<Response> {
  const e = c.env, db = e.DB;
  if (!configured(e)) return c.text("not configured", 503);
  if (!(await safeEqual(c.req.header("x-telegram-bot-api-secret-token") ?? "", e.TELEGRAM_WEBHOOK_SECRET!))) return c.text("forbidden", 403); // before the body is read
  if (Number(c.req.header("content-length") ?? 0) > 1_000_000) return c.text("too large", 413);
  let u: TgUpdate; try { const t = await c.req.text(); if (t.length > 1_000_000) return c.text("too large", 413); u = JSON.parse(t) as TgUpdate; } catch { return c.text("bad request", 400); }
  if (!u || !Number.isSafeInteger(u.update_id)) return c.text("bad request", 400);
  try {
    if (u.message) await linkMessage(e, u);
    else if (u.business_connection) await applyConnection(db, u.business_connection, [seen(db, u.update_id)]);
    else await businessMessage(db, u);
  } catch (x) { if (!isReplay(x)) { log("telegram_update_failed", { code: x instanceof SandboxError ? x.code : "error" }); return c.text("retry", 500); } }
  return c.json({ ok: true });
}

/** Connects only when the owner's Telegram id was verified by the linking code. */
export async function applyConnection(db: D1Database, b: TgConnection, extra: D1PreparedStatement[] = []): Promise<string> {
  const owner = String(b.user.id), can = b.rights?.can_reply ? 1 : 0, on = b.is_enabled ? 1 : 0, name = telegramDisplayName(b.user);
  const pend = db.prepare("INSERT INTO telegram_pending VALUES (?1,?2,?3,?4) ON CONFLICT(business_connection_id) DO UPDATE SET payload = ?3, updated_at = ?4 WHERE telegram_user_id = ?2").bind(b.id, owner, JSON.stringify({ id: b.id, user: { id: b.user.id, first_name: b.user.first_name, username: b.user.username }, is_enabled: b.is_enabled, rights: { can_reply: !!can } }), now());
  const link = await db.prepare("SELECT workspace_id FROM telegram_links WHERE telegram_user_id = ?").bind(owner).first<{ workspace_id: string }>();
  if (!link) { await db.batch([...extra, pend]); return "pending"; }
  const ws = link.workspace_id, cur = await db.prepare("SELECT * FROM telegram_connections WHERE owner_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 1").bind(owner, ws).first<Conn>(), other = await db.prepare("SELECT 1 x FROM telegram_connections WHERE workspace_id = ? AND owner_id <> ? AND status <> 'disconnected'").bind(ws, owner).first();
  // A late "disabled" event for a replaced connection must not switch off the current one.
  const state = cur && !on && cur.business_connection_id !== b.id ? "stale" : other && on ? "channel_limit" : !cur && !on ? "pending" : "bound";
  if (state !== "bound") { await db.batch([...extra, pend]); return state; }
  const bump = db.prepare("UPDATE workspaces SET version = version + 1 WHERE id = ?").bind(ws), err = on ? null : "connection_revoked", status = on ? "active" : "revoked";
  await db.batch([...extra, pend, cur ? db.prepare("UPDATE telegram_connections SET business_connection_id = ?, display_name = ?, status = ?, is_enabled = ?, can_reply = ?, last_sync_at = ?, last_error = ? WHERE id = ?").bind(b.id, name, status, on, can, now(), err, cur.id)
    : db.prepare("INSERT INTO telegram_connections(id, workspace_id, owner_id, business_connection_id, display_name, status, is_enabled, can_reply, last_sync_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(), ws, owner, b.id, name, status, on, can, now(), now()), bump]);
  return "bound";
}

async function businessMessage(db: D1Database, u: TgUpdate): Promise<void> {
  const p = parseBusinessUpdate(u); if (!p) return;
  const conn = await db.prepare("SELECT * FROM telegram_connections WHERE business_connection_id = ? AND status <> 'disconnected'").bind(p.connectionId).first<Conn>();
  if (!conn) { log("telegram_unknown_connection"); return; } // nothing about it is stored
  const ev = p.event;
  const extra = () => [seen(db, u.update_id), ...(ev.type === "message" ? [db.prepare("UPDATE telegram_connections SET last_inbound_at = ?, last_error = NULL WHERE id = ?").bind(now(), conn.id)] : [])];
  const full = !(await mutate(db, conn.workspace_id, (s) => applyEvent(s, { id: conn.id, provider: "telegram" }, ev), extra));
  if (full) await db.prepare("UPDATE telegram_connections SET last_error = 'beta_limit' WHERE id = ?").bind(conn.id).run();
}

/** "/start <token>" in the bot's private chat. The reply goes only to the person who opened a valid link. */
async function linkMessage(e: Env, u: TgUpdate): Promise<void> {
  const m = u.message!, db = e.DB, token = m.text?.match(/^\/start ([\w-]{20,64})$/)?.[1]; await seen(db, u.update_id).run();
  if (!token || !m.from || m.from.is_bot || m.chat.type !== "private" || m.chat.id !== m.from.id) return;
  const h = await sha256(token), code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
  const ch = await db.prepare("UPDATE telegram_challenges SET telegram_user_id = ?, code_hash = ? WHERE token_hash = ? AND used_at IS NULL AND telegram_user_id IS NULL AND expires_at > ? RETURNING workspace_id").bind(String(m.from.id), await sha256(`${token}:${code}`), h, now()).first<{ workspace_id: string }>();
  if (!ch) return;
  const w = await db.prepare("SELECT json_extract(data, '$.name') name FROM entities WHERE workspace_id = ? AND kind = 'workspace'").bind(ch.workspace_id).first<{ name: string }>();
  const r = await tg(api(e), f, "sendMessage", { chat_id: m.chat.id, text: `TOB AI: កូដភ្ជាប់ទៅ «${w?.name}» គឺ ${code}\nបញ្ចូលកូដនេះក្នុង TOB AI។ បើអ្នកមិនបានស្នើ កុំឱ្យកូដទៅអ្នកណា។\n\nLinking code: ${code}. Type it only in your own TOB AI account and never share it.` }).catch(() => null);
  if (!r?.data.ok) log("telegram_link_reply_failed");
}

/** Everything under /w/:ws that touches Telegram. Returns null when the request is not for this module. */
export async function telegramRoutes(e: Env, ws: string, user: string, role: string, method: string, path: string, body: unknown, origin: string): Promise<unknown | null> {
  const db = e.DB, p = path.split("?")[0]!, conv = p.match(/^\/conversations\/([\w-]+)\/(messages|allow-send|simulate)$/), k = `${method} ${p}`;
  if (k === "GET /version") return db.prepare("SELECT version FROM workspaces WHERE id = ?").bind(ws).first();
  if (k === "GET /connections") { const c = await connectionFor(db, ws), fb = await messengerStatus(e, ws); return { connections: [...(fb.connection ? [fb.connection] : []), ...(c ? [{ id: c.id, provider: "telegram", display_name: c.display_name, status: c.status, automation_enabled: false, is_enabled: !!c.is_enabled, rights: { can_reply: !!c.can_reply }, last_inbound_at: c.last_inbound_at, last_sync_at: c.last_sync_at, last_error: c.last_error, created_at: c.created_at }] : [])], messenger: fb.claim, available: { messenger: false, telegram: configured(e) }, outbound: "allowlist" }; }
  if (conv && method === "POST") {
    if (conv[2] === "allow-send") { if (role !== "owner") fail("role_required", 403); const b = z.object({ allow: z.boolean() }).safeParse(body); if (!b.success) return fail("validation", 422); return mutate(db, ws, (s) => { const c = s.convs.find((x) => x.id === conv[1] && x.real) ?? fail("not_found", 404); c.send_allowed = b.data.allow; c.handler = b.data.allow ? "ai" : "human"; if (!b.data.allow) c.suggestion = null; return { ok: true }; }); }
    const l = await load(db, ws), c = l?.state.convs.find((x) => x.id === conv[1]); if (!c?.real) return null;
    if (conv[2] === "simulate") return fail("beta_unavailable", 403); // never put words in a real customer's mouth
    return send(e, ws, conv[1]!, body);
  }
  if (!p.startsWith("/connections/")) return null;
  if (role !== "owner") fail("role_required", 403); if (!configured(e)) fail("provider_not_configured", 503);
  if (k === "POST /connections/telegram/start") {
    const token = randomToken(24); await db.batch([db.prepare("DELETE FROM telegram_challenges WHERE expires_at < ? OR (workspace_id = ? AND used_at IS NULL)").bind(now(), ws), db.prepare("INSERT INTO telegram_challenges(token_hash, workspace_id, user_id, expires_at) VALUES (?,?,?,?)").bind(await sha256(token), ws, user, new Date(Date.now() + 15 * 6e4).toISOString())]);
    return { url: `https://t.me/${EXPECTED_BOT}?start=${token}`, token, bot_username: EXPECTED_BOT, expires_in: 900 };
  }
  if (k === "POST /connections/telegram/confirm") {
    const b = z.object({ token: z.string().max(64), code: z.string().regex(/^\d{6}$/) }).safeParse(body); if (!b.success) return fail("validation", 422); const h = await sha256(b.data.token);
    const t = await db.prepare("UPDATE telegram_challenges SET attempts = attempts + 1 WHERE token_hash = ? AND workspace_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ? RETURNING telegram_user_id, code_hash, attempts").bind(h, ws, user, now()).first<{ telegram_user_id: string | null; code_hash: string | null; attempts: number }>();
    if (!t || t.attempts > 5) return fail("link_expired", 422); if (!t.code_hash) return fail("telegram_not_opened", 422); if (t.code_hash !== (await sha256(`${b.data.token}:${b.data.code}`))) return fail("wrong_code", 422);
    if (await db.prepare("SELECT 1 x FROM telegram_connections WHERE owner_id = ? AND workspace_id <> ? AND status <> 'disconnected'").bind(t.telegram_user_id, ws).first()) return fail("telegram_already_claimed");
    await db.batch([db.prepare("UPDATE telegram_challenges SET used_at = ? WHERE token_hash = ?").bind(now(), h), db.prepare("INSERT INTO telegram_links VALUES (?1,?2,?3,?4) ON CONFLICT(telegram_user_id) DO UPDATE SET workspace_id = ?2, user_id = ?3, verified_at = ?4").bind(t.telegram_user_id, ws, user, now())]);
    const pend = await db.prepare("SELECT payload FROM telegram_pending WHERE telegram_user_id = ? AND json_extract(payload, '$.is_enabled') = 1 ORDER BY updated_at DESC LIMIT 1").bind(t.telegram_user_id).first<{ payload: string }>();
    return { state: pend ? await applyConnection(db, JSON.parse(pend.payload) as TgConnection) : "pending" };
  }
  const m = p.match(/^\/connections\/([\w-]+)(\/check)?$/); if (!m) return null; const c = await connectionFor(db, ws); if (!c || c.id !== m[1]) return fail("not_found", 404);
  if (m[2] && method === "POST") {
    const state = await recheck(e, c);
    const info = await tg<{ url: string }>(api(e), f, "getWebhookInfo").catch(() => null);
    const latest = await connectionFor(db, ws);
    const rights = latest?.id !== c.id || latest.status !== "active" || !latest.is_enabled
      ? "connection_inactive" : !latest.can_reply ? "no_reply_right" : "ok";
    const webhook_ok = info?.data.ok === true && info.data.result?.url === origin + "/webhooks/telegram";
    return {
      ok: state === "ok" && rights === "ok" && webhook_ok,
      state: state === "revoked" ? "connection_revoked" : state !== "ok" || !info?.data.ok ? "provider_unreachable" : webhook_ok ? rights : "webhook_mismatch",
      webhook_ok,
    };
  }
  if (method === "PATCH") { const b = z.object({ enabled: z.boolean() }).strict().safeParse(body); if (!b.success) return fail("beta_unavailable", 403); if (!["active", "disabled"].includes(c.status)) fail("reconnect_required"); await db.prepare("UPDATE telegram_connections SET status = ? WHERE id = ?").bind(b.data.enabled ? "active" : "disabled", c.id).run(); return { ok: true }; }
  if (method === "DELETE") { await db.batch([db.prepare("UPDATE telegram_connections SET status = 'disconnected', is_enabled = 0 WHERE id = ?").bind(c.id), db.prepare("DELETE FROM telegram_links WHERE workspace_id = ?").bind(ws), db.prepare("DELETE FROM telegram_pending WHERE telegram_user_id = ?").bind(c.owner_id)]); return { ok: true, remote: "remove_in_telegram" }; } // shared webhook and other workspaces untouched
  return null;
}
async function recheck(e: Env, c: Conn): Promise<"ok" | "revoked" | "unverified"> {
  let r; try { r = await getBusinessConnection(api(e), f, c.business_connection_id); } catch { return "unverified"; }
  if ("error" in r) { if (r.error && r.error >= 400 && r.error < 500 && r.error !== 429 && r.error !== 401) { await e.DB.prepare("UPDATE telegram_connections SET status = 'revoked', is_enabled = 0, last_error = 'connection_revoked' WHERE id = ?").bind(c.id).run(); return "revoked"; } return "unverified"; }
  await e.DB.prepare("DELETE FROM telegram_updates WHERE received_at < ?").bind(new Date(Date.now() - 7 * 864e5).toISOString()).run(); // Telegram stops retrying after a day
  const b = r.connection, own = String(b.user.id) === c.owner_id; await e.DB.prepare("UPDATE telegram_connections SET is_enabled = ?, can_reply = ?, last_sync_at = ? WHERE id = ?").bind(b.is_enabled && own ? 1 : 0, b.rights?.can_reply ? 1 : 0, now(), c.id).run(); return own ? "ok" : "revoked";
}
async function send(e: Env, ws: string, id: string, raw: unknown): Promise<unknown> {
  const db = e.DB, before = await connectionFor(db, ws); if (before && (await recheck(e, before)) === "unverified") return fail("provider_unreachable", 502);
  const conn = await connectionFor(db, ws), r = await sendOnce(db, ws, id, raw, telegramLive(conn), (chat, t) => telegramSend(api(e), f, conn!.business_connection_id, chat, t));
  if (r.result?.kind === "rejected" && r.result.connection) await db.prepare("UPDATE telegram_connections SET status = 'revoked', last_error = ? WHERE id = ?").bind(r.result.code, conn!.id).run();
  return { message: r.message };
}

/** Operator checks and webhook registration. Reports facts about the bot, never the token, secret or a foreign webhook address. */
export async function ops(c: Context<App>): Promise<Response> {
  const e = c.env, t = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "", b = z.object({ action: z.enum(["status", "register", "messenger", "voice"]), audio: z.string().max(1_500_000).optional() }).safeParse(await c.req.json().catch(() => null)); if (!t || !b.success) return fail("not_found", 404);
  const ok = await e.DB.prepare("UPDATE ops_tokens SET used_at = ? WHERE token_hash = ? AND action = ? AND used_at IS NULL AND expires_at > ? RETURNING action").bind(now(), await sha256(t), b.data.action, now()).first(); if (!ok) return fail("not_found", 404);
  if (b.data.action === "messenger") return c.json(messengerConfigured(e) ? await inspect(e) : { state: "provider_not_configured" });
  if (b.data.action === "voice") { if (!e.GEMINI_API_KEY || !b.data.audio) return c.json({ state: "ai_not_configured" }); return c.json(await transcribe(e, Uint8Array.from(atob(b.data.audio), (x) => x.charCodeAt(0))).then((text) => ({ state: "ok", text }), (x) => ({ state: x instanceof Error ? x.message : "error" }))); }
  const target = `${new URL(c.req.url).origin}/webhooks/telegram`, a = api(e), secret = e.TELEGRAM_WEBHOOK_SECRET ?? "";
  type Info = { url: string; pending_update_count: number; last_error_date?: number; last_error_message?: string; allowed_updates?: string[]; max_connections?: number };
  const info = async () => { const r = await tg<Info>(a, f, "getWebhookInfo"); if (!r.data.ok) return fail("telegram_error", 502); const i = r.data.result!, own = i.url === target; return { state: !i.url ? "none" : own ? "registered" : "foreign", url: own ? i.url : i.url ? "(another address, hidden)" : "", pending_update_count: i.pending_update_count, last_error: i.last_error_message ? { at: new Date((i.last_error_date ?? 0) * 1000).toISOString(), message: i.last_error_message } : null, allowed_updates: i.allowed_updates ?? null, max_connections: i.max_connections ?? null }; };
  const settings = { token: !!e.TELEGRAM_BOT_TOKEN, username_matches: username(e).toLowerCase() === EXPECTED_BOT.toLowerCase(), secret_valid: /^[A-Za-z0-9_-]{16,256}$/.test(secret) }; if (!settings.token) return c.json({ settings });
  const me = await tg<{ id: number; username?: string; is_bot: boolean; can_connect_to_business?: boolean }>(a, f, "getMe").catch(() => null); if (!me?.data.ok) return c.json({ settings, getMe: "failed", error_code: me?.data.error_code ?? null });
  const bot = { id: me.data.result!.id, username: me.data.result!.username, secretary_mode: !!me.data.result!.can_connect_to_business }, matches = bot.username === EXPECTED_BOT, before = await info();
  if (b.data.action === "status") return c.json({ settings, bot, matches, target, webhook: before });
  if (!matches || !configured(e) || !settings.secret_valid || before.state === "foreign") return c.json({ registered: false, refused: !matches ? "wrong_bot" : before.state === "foreign" ? "foreign_webhook" : "settings", settings, bot, webhook: before });
  // drop_pending_updates is deliberately not sent: waiting updates are kept. One connection keeps updates in order.
  const s = await tg<boolean>(a, f, "setWebhook", { url: target, secret_token: secret, allowed_updates: TELEGRAM_UPDATES, max_connections: 1 }); return c.json({ registered: s.data.ok, error: s.data.ok ? null : s.data.description, bot, before, webhook: await info() });
}
