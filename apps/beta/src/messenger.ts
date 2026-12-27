/** One Facebook Page in the inbox. Replies are only ever sent by a person pressing Send, to chats the owner allowed. */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { SandboxError } from "@tob/shared";
import { hex, hmac, safeEqual } from "../../api/src/crypto.ts";
import { metaSend, parseWebhook, verifySignature, type MetaBody } from "../../api/src/channels/meta.ts";
import type { Env as ApiEnv } from "../../api/src/env.ts";
import { applyEvent, fail, log, mutate, now, sendOnce, type Live } from "./channel.ts";
import { autoDraft } from "./draft.ts";
import type { App, Env } from "./index.ts";

export interface Page { page_id: string; id: string; workspace_id: string; display_name: string; status: string; last_inbound_at: string | null; last_sync_at: string | null; last_error: string | null; created_at: string }
export const messengerConfigured = (e: Env) => !!(e.META_VERIFY_TOKEN && e.META_APP_SECRET && /^[1-9]\d{0,24}$/.test(e.META_PAGE_ID ?? ""));
const api = (e: Env) => ({ META_APP_ID: e.META_APP_ID, META_APP_SECRET: e.META_APP_SECRET, META_GRAPH_VERSION: e.META_GRAPH_VERSION || "v27.0" }) as ApiEnv, f: typeof fetch = (i, o) => fetch(i, o);
/** Pasted secrets often carry a space or line break. */
const pageToken = (e: Env) => (e.META_PAGE_ACCESS_TOKEN ?? "").trim();
/** Bound to the configured Page only: changing META_PAGE_ID disconnects the old binding. */
export const pageFor = (e: Env, ws: string) => e.DB.prepare("SELECT * FROM messenger_pages WHERE workspace_id = ? AND page_id = ?").bind(ws, e.META_PAGE_ID ?? "").first<Page>();
export const pageLive = (e: Env, p: Page | null): Live | null => p && { id: p.id, active: p.status === "active", can_reply: true, send_ready: !!e.META_PAGE_ACCESS_TOKEN };

type Graph = { id?: string; name?: string; data?: { permission?: string; status?: string }[]; error?: { code?: number; error_subcode?: number; type?: string } };
export async function graph(e: Env, path: string, proof: boolean) {
  const token = pageToken(e), u = new URL(`https://graph.facebook.com/${api(e).META_GRAPH_VERSION}/${path}`); if (proof) u.searchParams.set("appsecret_proof", hex(await hmac(e.META_APP_SECRET!, token)));
  const r = await f(u.toString(), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null); return r ? { status: r.status, d: (await r.json().catch(() => ({}))) as Graph } : null;
}
/** Asks Meta what this token is, and names the actual reason when it is refused. Never returns or logs the token. */
export async function inspect(e: Env): Promise<{ state: string; name?: string; detail: object }> {
  const t = e.META_PAGE_ACCESS_TOKEN ?? "", shape = { length: t.length, looks_like_token: /^EAA[A-Za-z0-9]+$/.test(t.trim()), stray_whitespace: t !== t.trim() };
  // The Messenger profile needs only pages_messaging. Reading the Page itself would need pages_read_engagement, which this app does not ask for.
  const path = `${e.META_PAGE_ID}/messenger_profile?fields=greeting`, err = (x: Awaited<ReturnType<typeof graph>>) => (x?.d.error ? { http: x.status, code: x.d.error.code, subcode: x.d.error.error_subcode, type: x.d.error.type } : null);
  const own = await graph(e, path, true); if (!own || own.status >= 500) return { state: "provider_unreachable", detail: { shape } };
  if (own.d.error) {
    const [plain, any] = [await graph(e, path, false), await graph(e, "me/messenger_profile?fields=greeting", true)], code = own.d.error.code ?? 0;
    const state = plain && !plain.d.error ? "app_secret_mismatch" : any && !any.d.error ? "wrong_page_token" : !shape.looks_like_token ? "token_malformed" : code === 190 ? "token_expired" : [10, 200, 230].includes(code) ? "permission_missing" : "token_rejected";
    log("messenger_token_refused", { state, ...err(own) }); return { state, detail: { shape, error: err(own), without_proof: err(plain) ?? "accepted", as_me: err(any) ?? "accepted" } };
  }
  const name = await graph(e, "me?fields=name", true); return { state: "ok", ...(name?.d.name ? { name: name.d.name.slice(0, 200) } : {}), detail: { shape, name: err(name) ?? "ok" } }; // the name is optional
}

export const messenger = new Hono<App>();
messenger.use("*", async (c, next) => { c.header("Cache-Control", "no-store"); if (!messengerConfigured(c.env)) return c.text("Messenger disabled", 503); await next(); });
messenger.get("/", async (c) => {
  const token = c.req.query("hub.verify_token"), challenge = c.req.query("hub.challenge");
  if (c.req.query("hub.mode") !== "subscribe" || !token || !(await safeEqual(token, c.env.META_VERIFY_TOKEN!))) return c.text("Forbidden", 403);
  return challenge && /^\d{1,64}$/.test(challenge) ? c.text(challenge) : c.text("Invalid challenge", 400);
});
messenger.post("/", bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
  const raw = new Uint8Array(await c.req.arrayBuffer()), db = c.env.DB;
  if (!(await verifySignature(c.env, raw, c.req.header("X-Hub-Signature-256")))) return c.text("Forbidden", 403); // before parsing
  let body: MetaBody; try { body = JSON.parse(new TextDecoder().decode(raw)) as MetaBody; } catch { return c.text("Invalid JSON", 400); }
  if (body?.object !== "page" || !Array.isArray(body.entry)) return c.text("Invalid event", 400);
  const events = (await parseWebhook(api(c.env), body)).filter((x) => x.scopeId === c.env.META_PAGE_ID); if (!events.length) return c.text("EVENT_RECEIVED");
  const page = await db.prepare("SELECT * FROM messenger_pages WHERE page_id = ? AND status <> 'disabled'").bind(c.env.META_PAGE_ID).first<Page>();
  if (!page) { log("messenger_unbound", { count: events.length }); return c.text("EVENT_RECEIVED"); } // nothing is stored until the Page belongs to a workspace
  const drafts = new Map<string, string>(); // newest message per chat
  for (const { event, dedupeKey } of events) {
    const at = now(), mark = () => [db.prepare("INSERT INTO messenger_events VALUES (?,?)").bind(dedupeKey, at), ...(event.type === "message" ? [db.prepare("UPDATE messenger_pages SET last_inbound_at = ?, last_error = NULL WHERE page_id = ?").bind(at, page.page_id)] : [])];
    try { if (!(await mutate(db, page.workspace_id, (s) => applyEvent(s, { id: page.id, provider: "messenger" }, event), mark))) await db.prepare("UPDATE messenger_pages SET last_error = 'beta_limit' WHERE page_id = ?").bind(page.page_id).run(); else if (event.type === "message") drafts.set(event.externalChatId, event.messageId); }
    catch (x) { if (/UNIQUE constraint failed: messenger_events/.test(String(x))) continue; log("messenger_event_failed", { code: x instanceof SandboxError ? x.code : "error" }); return c.text("retry", 500); } // Meta retries the batch; finished events are skipped
  }
  // Meta gets its answer at once; the draft is prepared afterwards.
  for (const [chat_id, message] of drafts) c.executionCtx.waitUntil(autoDraft(c.env, page.workspace_id, { connection_id: page.id, chat_id }, message).catch(() => log("draft_failed")));
  return c.text("EVENT_RECEIVED");
});

const shown = (p: Page) => ({ id: p.id, provider: "messenger", display_name: p.display_name, status: p.status, automation_enabled: false, is_enabled: p.status === "active", rights: { can_reply: true }, last_inbound_at: p.last_inbound_at, last_sync_at: p.last_sync_at, last_error: p.last_error, created_at: p.created_at });
/** The Messenger part of "GET /connections". */
export async function messengerStatus(e: Env, ws: string) {
  if (!messengerConfigured(e)) return { connection: null, claim: null };
  const p = await pageFor(e, ws); if (p) return { connection: shown(p), claim: null };
  const taken = await e.DB.prepare("SELECT 1 x FROM messenger_pages WHERE page_id = ?").bind(e.META_PAGE_ID).first(), c = await e.DB.prepare("SELECT code FROM messenger_claims WHERE workspace_id = ?").bind(ws).first<{ code: string }>();
  return { connection: null, claim: { open: !taken, code: taken ? null : c?.code ?? null } };
}
export async function messengerRoutes(e: Env, ws: string, role: string, method: string, path: string, body: unknown): Promise<unknown | null> {
  const db = e.DB, p = path.split("?")[0]!, k = `${method} ${p}`;
  if (k === "POST /connections/messenger/claim") {
    if (role !== "owner") fail("role_required", 403); if (!messengerConfigured(e)) fail("provider_not_configured", 503); if (await db.prepare("SELECT 1 x FROM messenger_pages WHERE page_id = ?").bind(e.META_PAGE_ID).first()) fail("page_already_claimed");
    const code = `MS-${[...crypto.getRandomValues(new Uint8Array(6))].map((x) => "ABCDEFGHJKMNPQRSTVWXYZ23456789"[x % 30]).join("")}`; // identifies the request; it grants nothing by itself
    await db.prepare("INSERT INTO messenger_claims VALUES (?1,?2,?3) ON CONFLICT(workspace_id) DO UPDATE SET code = ?2, requested_at = ?3").bind(ws, code, now()).run(); return { code };
  }
  const conv = p.match(/^\/conversations\/([\w-]+)\/messages$/);
  if (conv && method === "POST") {
    const row = await db.prepare("SELECT json_extract(data, '$.provider') p, json_extract(data, '$.real') r FROM entities WHERE workspace_id = ? AND kind = 'conversation' AND id = ?").bind(ws, conv[1]).first<{ p: string; r: number }>(); if (!row?.r || row.p !== "messenger") return null;
    const page = await pageFor(e, ws), r = await sendOnce(db, ws, conv[1]!, body, pageLive(e, page), (psid, t) => metaSend(api(e), f, page!.page_id, pageToken(e), psid, t));
    if (r.result?.kind === "rejected" && r.result.connection) await db.prepare("UPDATE messenger_pages SET status = 'error', last_error = ? WHERE page_id = ?").bind(r.result.code, page!.page_id).run(); return { message: r.message };
  }
  const m = p.match(/^\/connections\/([\w-]+)(\/check)?$/); if (!m) return null; const page = await pageFor(e, ws); if (!page || page.id !== m[1]) return null; if (role !== "owner") fail("role_required", 403);
  if (m[2] && method === "POST") {
    if (!e.META_PAGE_ACCESS_TOKEN) return { ok: false, state: "messenger_receive_only" };
    const r = await inspect(e); if (r.state === "provider_unreachable") return { ok: false, state: r.state }; const ok = r.state === "ok";
    await db.prepare("UPDATE messenger_pages SET status = ?, last_error = ?, last_sync_at = CASE WHEN ? THEN ? ELSE last_sync_at END, display_name = coalesce(?, display_name) WHERE page_id = ?").bind(page.status === "disabled" ? "disabled" : ok ? "active" : "error", ok ? null : r.state, ok ? 1 : 0, now(), ok ? r.name ?? null : null, page.page_id).run(); return { ok, state: r.state };
  }
  if (method === "PATCH") { const b = z.object({ enabled: z.boolean() }).strict().safeParse(body); if (!b.success) return fail("beta_unavailable", 403); if (page.status === "error") fail("reconnect_required"); await db.prepare("UPDATE messenger_pages SET status = ? WHERE page_id = ?").bind(b.data.enabled ? "active" : "disabled", page.page_id).run(); return { ok: true }; }
  if (method === "DELETE") { await db.batch([db.prepare("DELETE FROM messenger_pages WHERE page_id = ? AND workspace_id = ?").bind(page.page_id, ws), db.prepare("DELETE FROM messenger_claims WHERE workspace_id = ?").bind(ws)]); return { ok: true, remote: "ok" }; }
  return null;
}
