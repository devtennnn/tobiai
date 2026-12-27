/** Open registration: accounts and saved data on D1, simulated chats, and Telegram Business. One Facebook Page. */
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { DEFAULT_AGENT, handleSandbox, rulesProvider, SandboxError, WorkspaceCreate, type SandboxState } from "@tob/shared";
import { randomToken, sha256 } from "../../api/src/crypto.ts";
import { aiFor, limited, summarize, deferredAI, quotaFor } from "./draft.ts";
import { transcribeMessage } from "./voice.ts";
import { insertAll, load, save } from "./store.ts";
import { blockedBy } from "./channel.ts";
import { messenger, messengerRoutes, pageFor, pageLive } from "./messenger.ts";
import { connectionFor, ops, telegramLive, telegramRoutes, webhook } from "./telegram.ts";

export interface Env { DB: D1Database; GEMINI_API_KEY?: string; GEMINI_MODEL?: string; GEMINI_CALLS_PER_DAY?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_BOT_USERNAME?: string; TELEGRAM_WEBHOOK_SECRET?: string; META_VERIFY_TOKEN?: string; META_PAGE_ID?: string; META_APP_SECRET?: string; META_APP_ID?: string; META_PAGE_ACCESS_TOKEN?: string; META_GRAPH_VERSION?: string; GEMINI_CALLS_PER_WORKSPACE?: string }
export type App = { Bindings: Env; Variables: { user: string } };
const fail = (code: string, status = 409): never => { throw new SandboxError(code, status); }, COOKIE = "__Host-tob_beta", now = () => new Date().toISOString();
const root = new Hono<App>(), app = root.basePath("/api");
root.post("/webhooks/telegram", webhook); // machine to machine: authenticated by the secret header, so no origin check
root.route("/webhooks/meta", messenger);

const ipKey = async (c: Context<App>) => (await sha256(`ip:${new Date().toISOString().slice(0, 10)}:${c.req.header("cf-connecting-ip") ?? "local"}`)).slice(0, 24);
async function json(c: Context<App>): Promise<unknown> {
  if (!c.req.header("content-type")?.includes("application/json")) return undefined; const t = await c.req.text(); if (t.length > 100_000) fail("too_large", 413); try { return JSON.parse(t); } catch { return fail("invalid_json", 400); }
}
async function parse<T extends z.ZodType>(c: Context<App>, s: T): Promise<z.output<T>> { const r = s.safeParse(await json(c)); return r.success ? r.data : fail("validation", 422); }
async function signIn(c: Context<App>, user: string) {
  const token = randomToken(); await c.env.DB.batch([c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()), c.env.DB.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(await sha256(token), user, new Date(Date.now() + 30 * 864e5).toISOString())]);
  setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: "Strict", path: "/", maxAge: 30 * 86400 });
}
/** Easy to copy by hand: 25 letters and digits without look-alikes, about 123 bits. Only its hash is stored. */
function newKey() { const A = "ABCDEFGHJKMNPQRSTVWXYZ23456789", out: string[] = []; while (out.length < 25) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 240 && out.length < 25) out.push(A[b % 30]!); return `TOB-${out.join("").match(/.{5}/g)!.join("-")}`; }
const normal = (k: string) => k.toUpperCase().replace(/[^A-Z0-9]/g, "");

app.use("*", async (c, next) => { if (c.req.method !== "GET" && c.req.header("origin") !== new URL(c.req.url).origin) fail("bad_origin", 403); await next(); c.header("cache-control", "no-store"); c.header("x-content-type-options", "nosniff"); });
root.onError((e, c) => { if (e instanceof SandboxError) return c.json({ error: e.code, message: e.detail }, e.status as 409); console.error(JSON.stringify({ level: "error", event: "unhandled", name: e.name, message: /D1_|SQLITE/.test(e.message) ? e.message.slice(0, 120) : "" })); return c.json({ error: "internal" }, 500); });
root.notFound((c) => c.json({ error: "not_found" }, 404));

app.get("/health", async (c) => { await c.env.DB.prepare("SELECT count(*) FROM workspaces").first(); return c.json({ ok: true, database: "d1" }); });
app.get("/public/config", (c) => c.json({ error: "not_found" }, 404)); // the page falls back to the draft plans
app.post("/ops/telegram", ops);
app.post("/auth/signup", async (c) => {
  if (await limited(c.env.DB, `signup:${await ipKey(c)}`, 10, 3600)) fail("rate_limited", 429);
  const b = await parse(c, z.object({ name: z.string().trim().min(1).max(60) }));
  const key = newKey(), id = crypto.randomUUID(); await c.env.DB.prepare("INSERT INTO users(id, key_hash, display_name, created_at) VALUES (?,?,?,?)").bind(id, await sha256(normal(key)), b.name, now()).run();
  await signIn(c, id); return c.json({ key }, 201); // shown once
});
app.post("/auth/login", async (c) => {
  if (await limited(c.env.DB, `login:${await ipKey(c)}`, 20, 3600)) fail("rate_limited", 429);
  const b = await parse(c, z.object({ key: z.string().max(100) })), u = await c.env.DB.prepare("SELECT id FROM users WHERE key_hash = ?").bind(await sha256(normal(b.key))).first<{ id: string }>();
  if (!u) return fail("beta_key_wrong", 401); await signIn(c, u.id); return c.json({ ok: true });
});
app.use("*", async (c, next) => {
  const t = getCookie(c, COOKIE), s = t ? await c.env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(await sha256(t), now()).first<{ user_id: string }>() : null;
  if (!s) return fail("sign_in_required", 401); c.set("user", s.user_id); await next();
});
app.post("/auth/logout", async (c) => { await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(getCookie(c, COOKIE)!)).run(); deleteCookie(c, COOKIE, { path: "/", secure: true }); return c.json({ ok: true }); });
app.get("/me", async (c) => {
  const db = c.env.DB, uid = c.var.user; await db.prepare("DELETE FROM workspaces WHERE deletion_requested_at < ? AND id IN (SELECT workspace_id FROM members WHERE user_id = ?)").bind(new Date(Date.now() - 7 * 864e5).toISOString(), uid).run();
  const [u, w] = await db.batch<any>([db.prepare("SELECT display_name, locale FROM users WHERE id = ?").bind(uid), db.prepare("SELECT m.workspace_id id, m.role, e.data FROM members m JOIN workspaces w ON w.id = m.workspace_id JOIN entities e ON e.workspace_id = m.workspace_id AND e.kind = 'workspace' WHERE m.user_id = ? ORDER BY w.created_at").bind(uid)]);
  return c.json({ user_id: uid, email: "", platform_admin: false, profile: u!.results[0], workspaces: w!.results.map((x: any) => { const d = JSON.parse(x.data); return { id: x.id, role: x.role, name: d.name, is_demo: false, onboarding: d.onboarding }; }) });
});
app.patch("/me", async (c) => { const b = await parse(c, z.object({ display_name: z.string().trim().max(120) })); await c.env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(b.display_name, c.var.user).run(); return c.json({ ok: true }); });
app.post("/workspaces", async (c) => {
  const b = await parse(c, WorkspaceCreate), db = c.env.DB, n = await db.prepare("SELECT count(*) n FROM members WHERE user_id = ?").bind(c.var.user).first<{ n: number }>(); if (n!.n >= 3) fail("beta_limit");
  const id = crypto.randomUUID(), state: SandboxState = { workspace: { id, ...b, email: b.email ?? null, timezone: "Asia/Phnom_Penh", locale: "km", role: "owner", is_demo: false, onboarding: { step: 2 }, retention_days: 365, daily_ai_spend_limit_micros: 0, deletion_requested_at: null, created_at: now() }, agent: DEFAULT_AGENT, faqs: [], products: [], contacts: [], convs: [], orders: [], meta: { id: "meta", seq: 0, num: 100, play: 0 } };
  await db.batch([db.prepare("INSERT INTO workspaces(id, created_at) VALUES (?,?)").bind(id, now()), db.prepare("INSERT INTO members VALUES (?,?,'owner')").bind(id, c.var.user), ...insertAll(db, id, state)]); return c.json({ id }, 201);
});
app.all("/w/:ws/*", (c) => workspace(c)); app.all("/w/:ws", (c) => workspace(c));
async function workspace(c: Context<App>) {
  const ws = c.req.param("ws")!, db = c.env.DB, m = await db.prepare("SELECT role FROM members WHERE workspace_id = ? AND user_id = ?").bind(ws, c.var.user).first<{ role: string }>(); if (!m) return fail("not_found", 404);
  const u = new URL(c.req.url), path = u.pathname.slice(`/api/w/${ws}`.length) + u.search, method = c.req.method, write = method !== "GET", body = write ? await json(c) : undefined;
  if (write && (await limited(db, `write:${c.var.user}`, 120, 60))) fail("rate_limited", 429);
  if (path === "/deletion" && method === "POST") {
    const b = z.object({ confirm_name: z.string().max(120), cancel: z.boolean().default(false) }).safeParse(body); if (!b.success) return fail("validation", 422); if (m.role !== "owner") fail("role_required", 403);
    const l = (await load(db, ws))!; if (!b.data.cancel && b.data.confirm_name !== l.state.workspace.name) fail("name_mismatch", 422); const at = b.data.cancel ? null : now();
    await db.batch([db.prepare("UPDATE workspaces SET deletion_requested_at = ?, version = version + 1 WHERE id = ?").bind(at, ws), db.prepare("UPDATE entities SET data = json_set(data, '$.deletion_requested_at', ?) WHERE workspace_id = ? AND kind = 'workspace'").bind(at, ws)]); return c.json({ ok: true });
  }
  const members = (await db.prepare("SELECT m.user_id, m.role, u.display_name FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?").bind(ws).all()).results;
  const facebook = await messengerRoutes(c.env, ws, m.role, method, path, body); if (facebook !== null) return c.json(facebook as object);
  const handled = await telegramRoutes(c.env, ws, c.var.user, m.role, method, path, body, new URL(c.req.url).origin); if (handled !== null) return c.json(handled as object);
  const conn = await connectionFor(db, ws), page = await pageFor(c.env, ws);
  const sum = path.match(/^\/conversations\/([\w-]+)\/summary$/);
  if (sum && method === "POST") {
    const v = (await load(db, ws))?.state.convs.find((x) => x.id === sum[1]) ?? fail("not_found", 404); if (v.real && !v.send_allowed) fail("test_account_required"); if ((await aiFor(c.env, ws)).name === "demo-rules") fail("ai_not_configured", 503);
    return c.json({ summary: await summarize(c.env, ws, sum[1]!) });
  }
  const voice = path.match(/^\/conversations\/([\w-]+)\/transcribe$/);
  if (voice && method === "POST") {
    const b = z.object({ message_id: z.string().max(100) }).safeParse(body); if (!b.success) return fail("validation", 422);
    const v = (await load(db, ws))?.state.convs.find((x) => x.id === voice[1]) ?? fail("not_found", 404), m = v.messages.find((x: any) => x.id === b.data.message_id && x.direction === "in" && !x.deleted_at && x.attachments?.some((a: any) => a.type === "audio")) ?? fail("not_found", 404);
    if (v.real && !v.send_allowed) fail("test_account_required"); if (m.transcript) return c.json({ ok: true }); if ((await aiFor(c.env, ws)).name === "demo-rules") fail("ai_not_configured", 503);
    const why = await transcribeMessage(c.env, ws, v.id, m); if (why) fail(why, 502); return c.json({ ok: true });
  }
  const callsAi = write && /^\/(playground|conversations)/.test(path) && !/\/(read|takeover|resume|assign|notes|messages)$/.test(path);
  const ai = callsAi && c.env.GEMINI_API_KEY ? deferredAI(c.env, ws) : rulesProvider;
  if (method === "PUT" && path.split("?")[0] === "/agent" && (body as {mode?:string})?.mode === "auto") return fail("validation", 422);
  for (let i = 0; i < 4; i++) {
    const l = await load(db, ws); if (!l) return fail("not_found", 404);
    const r = await handleSandbox(l.state, method, path, body, { ai: path === "/playground" && ai.name === rulesProvider.name ? null : ai, userId: c.var.user, members, blocked: (x) => blockedBy(x, x.provider === "messenger" ? pageLive(c.env, page) : telegramLive(conn)), connectionName: (x) => (x.provider === "messenger" ? page?.display_name : conn?.display_name) });
    if (!write && path.split("?")[0] === "/billing") return c.json({ ...r, quota: await quotaFor(c.env, ws) });
    if (!write && path.split("?")[0] === "/agent" && r.mode === "auto") return c.json({ ...r, mode: "copilot" });
    if (!write || (await save(db, ws, l))) return c.json(path === "" && !write ? { ...r, role: m.role, is_demo: false } : r);
  }
  return fail("conversation_changed");
}
export default { fetch: root.fetch } satisfies ExportedHandler<Env>;
