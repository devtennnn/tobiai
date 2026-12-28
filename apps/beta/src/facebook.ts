/**
 * Two separate steps: signing in to TOB AI with Facebook, and checking what a person may do on their Pages.
 * Facebook access tokens live only inside one request. The check reads; it never connects, changes or messages anything.
 */
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { SandboxError } from "@tob/shared";
import { hex, hmac, randomToken, safeEqual, sha256 } from "../../api/src/crypto.ts";
import { parseSignedRequest } from "../../api/src/channels/meta.ts";
import type { Env as ApiEnv } from "../../api/src/env.ts";
import { fail, log, now } from "./channel.ts";
import { limited } from "./draft.ts";
import type { App, Env } from "./index.ts";
import { graph, pageFor } from "./messenger.ts";
import { COOKIE, ipKey, newKey, normal, parse, signIn } from "./session.ts";

type Purpose = "login" | "link" | "pages";
/** Signing in asks only who the person is. Page permissions are asked for only by the Page check. */
export const LOGIN_SCOPE = "public_profile", PAGE_SCOPES = ["pages_show_list", "pages_manage_metadata", "pages_messaging"];
const BROWSER = "__Host-tob_fb", version = (e: Env) => e.META_GRAPH_VERSION || "v27.0", callback = (c: Context<App>) => `${new URL(c.req.url).origin}/api/auth/facebook/callback`;

let known: { token: string; id: string } | null = null; // a deployment constant, not request data
/** The App ID is public. When it is not configured, Meta names the app that owns the Page token. */
export async function appId(e: Env): Promise<string | null> {
  if (/^\d{5,25}$/.test(e.META_APP_ID ?? "")) return e.META_APP_ID!; const token = e.META_PAGE_ACCESS_TOKEN; if (!token || !e.META_APP_SECRET) return null;
  if (known?.token === token) return known.id; const id = (await graph(e, "app?fields=id", true))?.d.id; if (!id || !/^\d{5,25}$/.test(id)) return null; known = { token, id }; return id;
}
const enabled = async (e: Env) => e.FACEBOOK_LOGIN === "on" && !!e.META_APP_SECRET && !!(await appId(e));

// Cloudflare Workers Builds may deploy the Worker before the additive D1 migration.
// Mirror 0004 here only for installations without its tables. Never replace existing rows.
const initialized = new WeakSet<D1Database>();
async function ensureFacebook(db:D1Database) {
  if (initialized.has(db)) return;
  const tables = await db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('facebook_identities','facebook_states','facebook_page_checks')").first<{n:number}>();
  if (tables?.n !== 3) await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS facebook_identities (facebook_user_id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, display_name TEXT NOT NULL DEFAULT '', linked_at TEXT NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS facebook_states (state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('login','link','pages')), user_id TEXT REFERENCES users(id) ON DELETE CASCADE, workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, facebook_user_id TEXT, display_name TEXT, expires_at TEXT NOT NULL, used_at TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS facebook_page_checks (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL CHECK (json_valid(data)), checked_at TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))"),
  ]);
  initialized.add(db);
}
export async function facebookStorage(c:Context<App>, next:()=>Promise<void>) {
  await ensureFacebook(c.env.DB);
  await next();
}

async function begin(c: Context<App>, purpose: Purpose, user: string | null, ws: string | null) {
  const e = c.env; if (!(await enabled(e))) fail("provider_not_configured", 503); if (await limited(e.DB, `fb:${await ipKey(c)}`, 20, 3600)) fail("rate_limited", 429);
  const state = randomToken(), browser = randomToken() + (user ? "." + await sha256(getCookie(c, COOKIE) ?? "") : ""), config = purpose === "pages" ? e.META_PAGES_CONFIG_ID : e.META_LOGIN_CONFIG_ID;
  await e.DB.batch([e.DB.prepare("DELETE FROM facebook_states WHERE expires_at < ?").bind(now()), e.DB.prepare("INSERT INTO facebook_states(state_hash, browser_hash, purpose, user_id, workspace_id, expires_at) VALUES (?,?,?,?,?,?)").bind(await sha256(state), await sha256(browser), purpose, user, ws, new Date(Date.now() + 10 * 60_000).toISOString())]);
  setCookie(c, BROWSER, browser, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 600 }); // Lax: it must come back from facebook.com
  const u = new URL(`https://www.facebook.com/${version(e)}/dialog/oauth`);
  u.search = new URLSearchParams({ client_id: (await appId(e))!, redirect_uri: callback(c), state, response_type: "code", ...(config ? { config_id: config } : { scope: purpose === "pages" ? PAGE_SCOPES.join(",") : LOGIN_SCOPE }), ...(purpose === "pages" ? { auth_type: "rerequest" } : {}) }).toString();
  return { url: u.toString() };
}

async function get<T>(e: Env, path: string, token: string, proof = true): Promise<T> {
  const u = new URL(`https://graph.facebook.com/${version(e)}/${path}`); if (proof) u.searchParams.set("appsecret_proof", hex(await hmac(e.META_APP_SECRET!, token)));
  const r = await fetch(u.toString(), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }), d = (await r.json().catch(() => ({}))) as T & { error?: { code?: number } };
  if (!r.ok || d.error) { log("facebook_refused", { step: path.split("?")[0]!.replace(/\d+/g, "#"), http: r.status, code: d.error?.code ?? null }); throw new Error("fb_failed"); } return d;
}
/** The code is worthless without our secret, so a token from here was issued to this app for this person. */
async function exchange(c: Context<App>, code: string): Promise<string> {
  const e = c.env, r = await fetch(`https://graph.facebook.com/${version(e)}/oauth/access_token`, { method: "POST", signal: AbortSignal.timeout(15_000), body: new URLSearchParams({ client_id: (await appId(e))!, client_secret: e.META_APP_SECRET!, redirect_uri: callback(c), code }) });
  const d = (await r.json().catch(() => ({}))) as { access_token?: string; error?: { code?: number; error_subcode?: number } }; if (!d.access_token) { log("facebook_refused", { step: "exchange", http: r.status, code: d.error?.code ?? null, subcode: d.error?.error_subcode ?? null }); throw new Error("fb_failed"); } return d.access_token;
}

const tasksFor = (tasks:string[] | null) => tasks ? [...new Set(tasks.map(t => String(t).replace(/^PROFILE_PLUS_/, "")))] : null;
export interface CheckedPage { id: string; name: string; tasks: string[] | null; scopes: string[] }
interface Stored { truncated?:boolean; pages: CheckedPage[]; granted: string[]; hidden: number; webhook: { page_id: string; fields: string[] | null; profile?:boolean|null } | null }
async function readPages(e: Env, ws: string, token: string): Promise<Stored> {
  const app = (await appId(e))!, perms = await get<{ data?: { permission: string; status: string }[] }>(e, "me/permissions", token), granted = (perms.data ?? []).filter((p) => p.status === "granted").map((p) => p.permission).filter((p) => PAGE_SCOPES.includes(p));
  // Which Pages each permission covers: the person can pick single Pages in Facebook's dialog.
  const about = await get<{ data?: { app_id?: string; is_valid?: boolean; granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(e, `debug_token?input_token=${encodeURIComponent(token)}`, `${app}|${e.META_APP_SECRET}`, false); if (!about.data?.is_valid || String(about.data.app_id) !== app) throw new Error("fb_failed");
  const only = new Map((about.data.granular_scopes ?? []).filter((g) => g.target_ids).map((g) => [g.scope, g.target_ids!.map(String)])), covers = (scope: string, id: string) => granted.includes(scope) && (only.get(scope)?.includes(id) ?? true);
  const pages: CheckedPage[] = []; let after = "", truncated = false;
  if (granted.includes("pages_show_list")) for (let i = 0; i < 3; i++) { // up to 300 Pages; Page tokens are deliberately not requested
    const r = await get<{ data?: { id: string; name?: string; tasks?: string[] }[]; paging?: { next?: string; cursors?: { after?: string } } }>(e, `me/accounts?fields=id,name,tasks&limit=100${after && `&after=${encodeURIComponent(after)}`}`, token);
    for (const p of r.data ?? []) pages.push({ id: String(p.id), name: String(p.name ?? "").slice(0, 200), tasks: Array.isArray(p.tasks) ? tasksFor(p.tasks.slice(0,20)) : null, scopes: PAGE_SCOPES.filter((x) => covers(x, String(p.id))) }); after = r.paging?.next ? r.paging.cursors?.after ?? "" : ""; truncated = !!r.paging?.next; if (!after) break;
  }
  const unique = [...new Map(pages.map(p=>[p.id,p])).values()];
  const seen = new Set(unique.map((p) => p.id)), hidden = new Set([...only.values()].flat().filter((id) => !seen.has(id))).size;
  // For the Page already connected here: is Meta really delivering its messages? Read with the server's own token.
  const conn = await pageFor(e, ws); let webhook: Stored["webhook"] = null;
  if (conn && seen.has(conn.page_id) && e.META_PAGE_ACCESS_TOKEN) {
    const [sub,profile] = await Promise.all([
      graph(e,conn.page_id+"/subscribed_apps?fields=id,subscribed_fields",true),
      graph(e,conn.page_id+"/messenger_profile?fields=greeting",true)
    ]);
    const data = sub?.d as {error?:unknown;data?:{id?:string;subscribed_fields?:string[]}[];paging?:{next?:string}}|undefined;
    const match = data?.data?.find(a=>String(a.id)===app);
    const fields = !sub || sub.status!==200 || !data?.data || data.error ? null :
      match ? match.subscribed_fields ?? null : data.paging?.next ? null : [];
    webhook = { page_id:conn.page_id, fields, profile:
      profile?.status===200 && Array.isArray(profile.d.data) && !profile.d.error ? true :
      [10,190,200].includes(profile?.d.error?.code ?? 0) ? false : null };
  }
  return { pages:unique, granted, hidden, webhook, truncated };
}
/** What stands between TOB AI and one Page. Empty lists mean nothing is missing on the Facebook side. */
export function access(p: CheckedPage) {
  const roles = tasksFor(p.tasks);
  const lack = (scopes: string[], tasks: string[]) => [...scopes.filter((s) => !p.scopes.includes(s)), ...(roles ? tasks.filter((t) => !roles.includes(t)) : ["TASKS_UNKNOWN"])];
  return { read: lack(["pages_messaging", "pages_manage_metadata"], ["MESSAGING", "MODERATE"]), reply: lack(["pages_messaging"], ["MESSAGING"]) };
}

const ERRORS = new Set(["fb_cancelled", "fb_state", "fb_failed", "fb_already_linked", "fb_other_account", "fb_link_first", "role_required"]);
/** Public part: start, return from Facebook, and the choice a new visitor makes. */
export const facebookPublic = new Hono<App>();
facebookPublic.get("/", async (c) => c.json({ enabled: await enabled(c.env) }));
facebookPublic.post("/start", async (c) => c.json(await begin(c, "login", null, null)));
facebookPublic.get("/callback", async (c) => {
  const e = c.env, db = e.DB, state = c.req.query("state") ?? "", browser = getCookie(c, BROWSER) ?? "", at = now(); c.header("referrer-policy", "no-referrer");
  const s = state && browser ? await db.prepare("UPDATE facebook_states SET used_at = ?1 WHERE state_hash = ?2 AND browser_hash = ?3 AND used_at IS NULL AND expires_at > ?1 RETURNING *").bind(at, await sha256(state), await sha256(browser)).first<{ state_hash: string; purpose: Purpose; user_id: string | null; workspace_id: string | null }>() : null;
  const home = s?.purpose === "link" ? "/app/settings" : s?.purpose === "pages" ? "/app/connections" : "/login", back = (fb: string, to = home, keep = false) => { if (!keep) deleteCookie(c, BROWSER, { path: "/", secure: true }); return c.redirect(`${to}?fb=${fb}#fb`, 302); }; // "#fb" replaces the "#_=_" Facebook adds
  if (!s) return back("fb_state"); if (c.req.query("error")) return back("fb_cancelled"); const code = c.req.query("code"); if (!code) return back("fb_failed");
  try {
    // The Strict session cookie is absent on the cross-site return. Its hash was
    // bound to this one-use browser nonce when the signed-in owner started OAuth.
    if (s.user_id && !await db.prepare("SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?").bind(browser.split(".")[1] ?? "",s.user_id,now()).first()) return back("fb_state");
    const token = await exchange(c, code), me = await get<{ id?: string; name?: string }>(e, "me?fields=id,name", token); if (!/^\d{1,30}$/.test(me.id ?? "")) return back("fb_failed");
    const id = me.id!, name = String(me.name ?? "").slice(0, 120), owner = (await db.prepare("SELECT user_id FROM facebook_identities WHERE facebook_user_id = ?").bind(id).first<{ user_id: string }>())?.user_id;
    if (s.purpose === "login") {
      if (owner) { await signIn(c, owner); return back("ok", "/app"); }
      await db.prepare("UPDATE facebook_states SET facebook_user_id = ?, display_name = ? WHERE state_hash = ?").bind(id, name, s.state_hash).run(); return back("new", "/login", true); // the visitor decides: existing account or new one
    }
    if (s.purpose === "link") return back((await link(db, s.user_id!, id, name)) ? "linked" : "fb_already_linked");
    if (!owner) return back("fb_link_first"); if (owner !== s.user_id) return back("fb_other_account");
    if ((await db.prepare("SELECT role FROM members WHERE workspace_id = ? AND user_id = ?").bind(s.workspace_id, s.user_id).first<{ role: string }>())?.role !== "owner") return back("role_required");
    const data = JSON.stringify(await readPages(e, s.workspace_id!, token)); await db.prepare("INSERT INTO facebook_page_checks VALUES (?1,?2,?3,?4) ON CONFLICT(workspace_id, user_id) DO UPDATE SET data = ?3, checked_at = ?4").bind(s.workspace_id, s.user_id, data, now()).run(); return back("checked");
  } catch (x) { const k = x instanceof SandboxError ? x.code : x instanceof Error ? x.message : ""; if (!ERRORS.has(k)) log("facebook_callback_failed", { purpose: s.purpose }); return back(ERRORS.has(k) ? k : "fb_failed"); }
});
/** One Facebook account per TOB AI account, both ways. Nothing is taken over: an existing link always wins. */
async function link(db: D1Database, user: string, facebook: string, name: string): Promise<boolean> {
  await db.prepare("INSERT INTO facebook_identities VALUES (?,?,?,?) ON CONFLICT DO NOTHING").bind(facebook, user, name, now()).run();
  return !!(await db.prepare("UPDATE facebook_identities SET display_name = ? WHERE facebook_user_id = ? AND user_id = ? RETURNING user_id").bind(name, facebook, user).first());
}
facebookPublic.post("/complete", async (c) => {
  const db = c.env.DB, b = await parse(c, z.discriminatedUnion("action", [z.object({ action: z.literal("create") }), z.object({ action: z.literal("link"), key: z.string().max(100) })])), browser = await sha256(getCookie(c, BROWSER) ?? "");
  if (await limited(db, `login:${await ipKey(c)}`, 20, 3600)) fail("rate_limited", 429);
  const u = b.action === "link" ? await db.prepare("SELECT id FROM users WHERE key_hash = ?").bind(await sha256(normal(b.key))).first<{ id: string }>() : null; if (b.action === "link" && !u) fail("beta_key_wrong", 401); // checked first, so a typo does not use up the visit
  const s = await db.prepare("DELETE FROM facebook_states WHERE browser_hash = ? AND purpose = 'login' AND facebook_user_id IS NOT NULL AND expires_at > ? RETURNING facebook_user_id id, display_name name").bind(browser, now()).first<{ id: string; name: string }>(); if (!s) return fail("fb_state");
  deleteCookie(c, BROWSER, { path: "/", secure: true }); let user = u?.id ?? "", key: string | null = null;
  if (!user) { key = newKey(); user = crypto.randomUUID(); await db.prepare("INSERT INTO users(id, key_hash, display_name, created_at) VALUES (?,?,?,?)").bind(user, await sha256(normal(key)), s.name.slice(0, 60), now()).run(); }
  if (!(await link(db, user, s.id, s.name))) { if (key) await db.prepare("DELETE FROM users WHERE id = ?").bind(user).run(); return fail("fb_already_linked"); }
  await signIn(c, user); return c.json({ key }, key ? 201 : 200); // the key is a way back in without Facebook, shown once
});

/** Signed-in part: linking the account that already exists. */
export const facebookAccount = new Hono<App>();
facebookAccount.get("/", async (c) => { const o = new URL(c.req.url).origin; return c.json({ enabled: await enabled(c.env), linked: await c.env.DB.prepare("SELECT display_name name, linked_at FROM facebook_identities WHERE user_id = ?").bind(c.var.user).first(), setup: { redirect_uri: callback(c), deauthorize_url: `${o}/webhooks/facebook/deauthorize`, data_deletion_url: `${o}/webhooks/facebook/data-deletion` } }); });
facebookAccount.post("/start", async (c) => { if (await c.env.DB.prepare("SELECT 1 x FROM facebook_identities WHERE user_id = ?").bind(c.var.user).first()) fail("fb_unlink_first"); return c.json(await begin(c, "link", c.var.user, null)); });
facebookAccount.delete("/", async (c) => { await c.env.DB.batch([c.env.DB.prepare("DELETE FROM facebook_identities WHERE user_id = ?").bind(c.var.user), c.env.DB.prepare("DELETE FROM facebook_page_checks WHERE user_id = ?").bind(c.var.user)]); return c.json({ ok: true }); }); // the connected Page stays as it is

/** The Page check inside a workspace. Results are visible only to the person who ran it. */
export async function facebookPages(c: Context<App>, ws: string, role: string, method: string, path: string): Promise<object | null> {
  const db = c.env.DB, p = path.split("?")[0]; if (!p!.startsWith("/facebook/pages")) return null; if (role !== "owner") fail("role_required", 403);
  if (method === "POST" && p === "/facebook/pages/start") { if (!(await db.prepare("SELECT 1 x FROM facebook_identities WHERE user_id = ?").bind(c.var.user).first())) fail("fb_link_first"); return begin(c, "pages", c.var.user, ws); }
  if (method !== "GET" || p !== "/facebook/pages") return null;
  await db.prepare("DELETE FROM facebook_page_checks WHERE checked_at < ?").bind(new Date(Date.now() - 7 * 864e5).toISOString()).run();
  const r = await db.prepare("SELECT data, checked_at FROM facebook_page_checks WHERE workspace_id = ? AND user_id = ?").bind(ws, c.var.user).first<{ data: string; checked_at: string }>(), conn = await pageFor(c.env, ws); if (!r) return { checked_at: null, pages: [], connected_page: conn?.display_name ?? null };
  const d = JSON.parse(r.data) as Stored;
  return { checked_at: r.checked_at, granted: d.granted, hidden: d.hidden, truncated: !!d.truncated, connected_page: conn?.display_name ?? null, connected_listed: !conn || d.pages.some((x) => x.id === conn.page_id), pages: d.pages.map((x) => {
    const on = conn?.page_id === x.id, fields = on && d.webhook?.page_id === x.id ? d.webhook.fields : null; // null: Meta did not say
    const active = conn?.status === "active";
    const profile = d.webhook?.page_id === x.id ? d.webhook.profile ?? null : null;
    return { id:x.id, name:x.name, tasks:tasksFor(x.tasks), scopes:x.scopes, missing:access(x), connected:on, now:on ? {
      receiving: !active ? false : fields?.includes("messages") ?? null,
      replying: !active || !c.env.META_PAGE_ACCESS_TOKEN ? false : profile,
      webhook_fields:fields, last_inbound_at:conn!.last_inbound_at
    } : null };
  }) };
}

/** Meta calls these when a person removes the app or asks for deletion. The signature proves it is Meta. */
export async function facebookRemoval(c: Context<App>): Promise<Response> {
  const e = c.env, form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>), r = await parseSignedRequest(e as unknown as ApiEnv, typeof form.signed_request === "string" ? form.signed_request.slice(0, 5000) : ""); if (!r) return c.json({ error: "bad_signature" }, 403);
  await e.DB.batch([e.DB.prepare("DELETE FROM facebook_page_checks WHERE user_id IN (SELECT user_id FROM facebook_identities WHERE facebook_user_id = ?)").bind(r.user_id), e.DB.prepare("DELETE FROM facebook_states WHERE facebook_user_id = ?").bind(r.user_id), e.DB.prepare("DELETE FROM facebook_identities WHERE facebook_user_id = ?").bind(r.user_id)]);
  if (c.req.param("kind") === "deauthorize") return c.json({ ok: true }); const code = await receipt(e, randomToken(9).replace(/[^A-Za-z0-9]/g, "x")); return c.json({ url: `${new URL(c.req.url).origin}/data-deletion?code=${code}`, confirmation_code: code });
}
const receipt = async (e: Env, id: string) => `${id}${hex(await hmac(e.META_APP_SECRET!, `deletion:${id}`)).slice(0, 20)}`; // proves itself, so nothing about the person is kept
export async function deletionStatus(c: Context<App>): Promise<Response> { const code = c.req.param("code") ?? "", ok = /^[A-Za-z0-9]{12}[0-9a-f]{20}$/.test(code) && !!c.env.META_APP_SECRET && (await safeEqual(await receipt(c.env, code.slice(0, 12)), code)); return ok ? c.json({ status: "completed" }) : c.json({ error: "not_found" }, 404); }
