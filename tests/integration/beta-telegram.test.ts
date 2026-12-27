import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker, { type Env } from "../../apps/beta/src/index.ts";
const B = "https://tob-ai-beta.example", HOOK = "hook_secret-0123456789", TOKEN = "777:TEST-TOKEN-NOT-REAL"; let env: Env, stop: () => Promise<void>, uid = 0, mid = 5000;
const calls: { method: string; body: any }[] = []; let reply: (m: string, b: any) => object | undefined = () => undefined, hookUrl = "";
const call = async (path: string, init: RequestInit = {}) => worker.fetch!(new Request(B + path, init) as never, env, {} as never), json = async (r: Response) => ({ s: r.status, j: (await r.json().catch(() => null)) as any });
const tg = (u: object, secret: string | null = HOOK, id = ++uid) => call("/webhooks/telegram", { method: "POST", headers: secret === null ? {} : { "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify({ update_id: id, ...u }) });
const sent = () => calls.filter((c) => c.method === "sendMessage"), one = async (sql: string) => (await env.DB.prepare(sql).all()).results as any[];
beforeAll(async () => {
  const p = await getPlatformProxy<Env>({ configPath: "apps/beta/wrangler.jsonc", persist: false }); stop = p.dispose; env = { DB: p.env.DB, BETA_INVITE_CODE: "CODE", TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: "@TOBAI_KH_bot", TELEGRAM_WEBHOOK_SECRET: HOOK };
  for (const f of readdirSync("apps/beta/migrations").sort()) { const sql = readFileSync(`apps/beta/migrations/${f}`, "utf8").replace(/^--.*$/gm, ""); await env.DB.batch(sql.split(/;\s*$/m).map((x) => x.trim()).filter(Boolean).map((x) => env.DB.prepare(x))); }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith(`https://api.telegram.org/bot${TOKEN}/`)) throw new Error("unexpected call"); const method = String(url).split("/").pop()!, body = JSON.parse(String(init.body)); calls.push({ method, body }); const c = reply(method, body); if (c) return Response.json(c);
    if (method === "getMe") return Response.json({ ok: true, result: { id: 777, is_bot: true, username: "TOBAI_KH_bot", can_connect_to_business: true } }); if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: hookUrl, pending_update_count: 3 } }); if (method === "setWebhook") { hookUrl = body.url; return Response.json({ ok: true, result: true }); }
    if (method === "getBusinessConnection") return Response.json({ ok: true, result: { id: body.business_connection_id, user: { id: Number(body.business_connection_id.replace(/\D/g, "")) }, user_chat_id: 1, date: 1, is_enabled: true, rights: { can_reply: true } } }); return Response.json({ ok: true, result: { message_id: ++mid } });
  });
}, 60_000);
afterAll(async () => { vi.unstubAllGlobals(); await stop?.(); }); beforeEach(() => { calls.length = 0; reply = () => undefined; });
async function user(name: string) { const r = await call("/api/auth/signup", { method: "POST", headers: { origin: B, "content-type": "application/json", "cf-connecting-ip": name }, body: JSON.stringify({ invite_code: "CODE", name }) }), cookie = r.headers.get("set-cookie")!.split(";")[0]!; const api = async (m: string, p: string, b?: unknown) => json(await call(`/api${p}`, { method: m, headers: { origin: B, cookie, ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}) })); const ws = (await api("POST", "/workspaces", { name, business_type: "hotel" })).j.id; return { ws, w: (m: string, p: string, b?: unknown) => api(m, `/w/${ws}${p}`, b) }; }
const bc = (owner: number, on = true, can = true, id = `bc${owner}`) => ({ business_connection: { id, user: { id: owner, first_name: "Owner" }, user_chat_id: owner, date: 1, is_enabled: on, rights: can ? { can_reply: true } : {} } });
const msg = (owner: number, chat: number, id: number, text: string, x: object = {}) => ({ message_id: id, business_connection_id: `bc${owner}`, from: { id: chat, first_name: "សុខា" }, chat: { id: chat, type: "private" }, date: Math.floor(Date.now() / 1000), text, ...x });
async function linked(name: string, owner: number) { const u = await user(name), s = (await u.w("POST", "/connections/telegram/start")).j; await tg({ message: { message_id: 1, from: { id: owner, first_name: "Owner" }, chat: { id: owner, type: "private" }, date: 1, text: `/start ${s.token}` } }); const code = sent().at(-1)!.body.text.match(/\d{6}/)[0]; expect((await u.w("POST", "/connections/telegram/confirm", { token: s.token, code })).j.state).toBe("pending"); await tg(bc(owner)); calls.length = 0; return u; }
const first = async (u: Awaited<ReturnType<typeof user>>) => { const c = (await u.w("GET", "/conversations")).j.conversations[0]; return (await u.w("GET", `/conversations/${c.id}`)).j; };

describe("webhook", () => {
  it("rejects missing and wrong secrets, other methods and junk, and stores nothing", async () => {
    for (const s of [null, "", "wrong", HOOK + "x"]) expect((await tg(bc(1), s)).status).toBe(403); expect((await call("/webhooks/telegram")).status).toBe(404);
    expect((await call("/webhooks/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": HOOK }, body: "{" })).status).toBe(400); expect((await one("SELECT count(*) n FROM telegram_updates"))[0].n).toBe(0);
    const keep = env.TELEGRAM_BOT_USERNAME; env.TELEGRAM_BOT_USERNAME = "@another_bot"; expect((await tg(bc(1))).status).toBe(503); env.TELEGRAM_BOT_USERNAME = keep;
  });
  it("ignores messages for unknown connections", async () => { expect((await tg({ business_message: msg(9999, 1, 1, "secret text") })).status).toBe(200); expect(await one("SELECT * FROM entities WHERE data LIKE '%secret text%'")).toHaveLength(0); });
});
it("links with a code, receives messages, and never answers or sends by itself", async () => {
  const u = await linked("Alpha", 101); expect((await u.w("GET", "/connections")).j.connections[0]).toMatchObject({ status: "active", automation_enabled: false, rights: { can_reply: true } });
  await u.w("PUT", "/agent", { ...(await u.w("GET", "/agent")).j, mode: "auto" }); // even with "automatic" chosen
  await tg({ business_message: msg(101, 201, 10, "សួស្តី") }, HOOK, 7001); await tg({ business_message: msg(101, 201, 10, "សួស្តី") }, HOOK, 7001); const d = await first(u); expect(d.messages).toHaveLength(1); expect(d.suggestion).toBeNull(); expect(calls).toHaveLength(0);
  expect(JSON.stringify(d)).not.toContain("chat_id"); expect(d.conversation.blocked).toBe("test_account_required"); const id = d.conversation.id;
  expect((await u.w("POST", `/conversations/${id}/messages`, { body: "x", client_key: "key-000001" })).j.error).toBe("test_account_required"); expect((await u.w("POST", `/conversations/${id}/simulate`, { body: "fake" })).s).toBe(403); expect(sent()).toHaveLength(0);
  await u.w("POST", `/conversations/${id}/allow-send`, { allow: true }); await u.w("POST", `/conversations/${id}/notes`, { body: "INTERNAL" });
  const r = (await u.w("POST", `/conversations/${id}/messages`, { body: "ជំរាបសួរ", client_key: "key-000002" })).j.message; expect(r.status).toBe("accepted"); expect(sent()[0]!.body).toEqual({ business_connection_id: "bc101", chat_id: 201, text: "ជំរាបសួរ" });
  await u.w("POST", `/conversations/${id}/messages`, { body: "ជំរាបសួរ", client_key: "key-000002" }); expect(sent()).toHaveLength(1); expect(JSON.stringify(calls)).not.toContain("INTERNAL");
  await tg({ business_message: msg(101, 201, mid, "ជំរាបសួរ", { from: { id: 101 }, sender_business_bot: { id: 777 } }) }); expect((await first(u)).messages).toHaveLength(2); // our own echo
});
it("edits, deletions and out-of-order messages", async () => {
  const u = await linked("Edit", 102), t = Math.floor(Date.now() / 1000); await tg({ business_message: msg(102, 202, 2, "ទីពីរ") }); await tg({ business_message: msg(102, 202, 1, "ទីមួយ", { date: t - 60 }) }); expect((await first(u)).messages.map((m: any) => m.body)).toEqual(["ទីមួយ", "ទីពីរ"]);
  await tg({ edited_business_message: msg(102, 202, 2, "កែ") }); await tg({ deleted_business_messages: { business_connection_id: "bc102", chat: { id: 202 }, message_ids: [1] } }); const m = (await first(u)).messages; expect(m[1].body).toBe("កែ"); expect(m[0]).toMatchObject({ body: "" }); expect(m[0].deleted_at).toBeTruthy();
});
it("window, revoked rights, timeout, disconnect", async () => {
  const u = await linked("Policy", 103), t = Math.floor(Date.now() / 1000); await tg({ business_message: msg(103, 203, 1, "old", { date: t - 25 * 3600 }) }); let d = await first(u); const id = d.conversation.id, say = (k: string) => u.w("POST", `/conversations/${id}/messages`, { body: "hi", client_key: `key-${k}-0000` }); await u.w("POST", `/conversations/${id}/allow-send`, { allow: true });
  expect((await say("a")).j.error).toBe("window_closed"); await tg({ business_message: msg(103, 203, 2, "new") });
  reply = (m) => (m === "getBusinessConnection" ? { ok: true, result: { id: "bc103", user: { id: 103 }, user_chat_id: 1, date: 1, is_enabled: true, rights: {} } } : undefined); expect((await say("b")).j.error).toBe("no_reply_right"); expect(sent()).toHaveLength(0);
  reply = (m) => { if (m === "sendMessage") throw new Error("timeout"); return undefined; }; expect((await say("c")).j.message.status).toBe("unknown"); reply = () => undefined; await say("c"); expect(sent()).toHaveLength(1);
  d = await first(u); await u.w("POST", `/messages/${d.messages.at(-1).id}/reconcile`, { outcome: "not_delivered" }); expect((await first(u)).messages.at(-1).status).toBe("failed");
  await tg(bc(103, false)); expect((await say("d")).j.error).toMatch(/connection_inactive|provider/); await tg(bc(103)); const c = (await u.w("GET", "/connections")).j.connections[0]; calls.length = 0; await u.w("DELETE", `/connections/${c.id}`); expect(calls).toHaveLength(0); await tg({ business_message: msg(103, 203, 9, "after") }); expect((await first(u)).messages.some((m: any) => m.body === "after")).toBe(false);
});
it("keeps businesses apart and refuses a second claim", async () => {
  const a = await linked("One", 104), b = await linked("Two", 105); await tg({ business_message: msg(104, 204, 1, "for one") }); expect((await b.w("GET", "/conversations")).j.conversations).toHaveLength(0); const id = (await first(a)).conversation.id; for (const p of ["messages", "allow-send"]) expect((await b.w("POST", `/conversations/${id}/${p}`, { allow: true, body: "x", client_key: "12345678" })).s).toBe(404);
  const s = (await b.w("POST", "/connections/telegram/start")).j; await tg({ message: { message_id: 1, from: { id: 104, first_name: "x" }, chat: { id: 104, type: "private" }, date: 1, text: `/start ${s.token}` } }); const code = sent().at(-1)!.body.text.match(/\d{6}/)[0]; expect((await b.w("POST", "/connections/telegram/confirm", { token: s.token, code: code === "000000" ? "111111" : "000000" })).j.error).toBe("wrong_code"); expect((await b.w("POST", "/connections/telegram/confirm", { token: s.token, code })).j.error).toBe("telegram_already_claimed");
});
describe("operator endpoint", () => {
  const ops = async (action: string, as = action) => { const t = `t${Math.random()}`; await env.DB.prepare("INSERT INTO ops_tokens VALUES (?,?,?,NULL)").bind(createHash("sha256").update(t).digest("hex"), as, new Date(Date.now() + 6e4).toISOString()).run(); const go = async () => { const r = await call("/api/ops/telegram", { method: "POST", headers: { origin: B, "content-type": "application/json", authorization: `Bearer ${t}` }, body: JSON.stringify({ action }) }), text = await r.text(); expect(text).not.toContain(TOKEN); expect(text).not.toContain(HOOK); return { s: r.status, j: JSON.parse(text) }; }; return go; };
  it("tokens are single-use and tied to one action; status changes nothing", async () => { const go = await ops("status"); expect((await go()).j).toMatchObject({ matches: true, bot: { secretary_mode: true }, webhook: { state: "none", pending_update_count: 3 } }); expect(calls.map((c) => c.method)).not.toContain("setWebhook"); expect((await go()).s).toBe(404); expect((await (await ops("register", "status"))()).s).toBe(404); });
  it("never replaces a foreign webhook or uses another bot", async () => { hookUrl = "https://other.example/hook?key=abc"; let r = (await (await ops("register"))()).j; expect(r).toMatchObject({ registered: false, refused: "foreign_webhook" }); expect(JSON.stringify(r)).not.toContain("other.example"); hookUrl = ""; reply = (m) => (m === "getMe" ? { ok: true, result: { id: 1, is_bot: true, username: "khgram_bot" } } : undefined); r = (await (await ops("register"))()).j; expect(r.refused).toBe("wrong_bot"); expect(calls.map((c) => c.method)).not.toContain("setWebhook"); });
  it("registers with the secret and keeps pending updates", async () => { const r = (await (await ops("register"))()).j; expect(r).toMatchObject({ registered: true, webhook: { state: "registered", url: `${B}/webhooks/telegram` } }); const b = calls.find((c) => c.method === "setWebhook")!.body; expect(b).toMatchObject({ secret_token: HOOK, max_connections: 1 }); expect(b).not.toHaveProperty("drop_pending_updates"); });
});

it("checks the full beta webhook URL and keeps other webhook addresses private", async () => {
  const u = await linked("Check webhook", 981);
  const id = (await u.w("GET", "/connections")).j.connections[0].id;
  const check = async () => (await u.w("POST", "/connections/" + id + "/check")).j;
  const prev = hookUrl;
  try {
    hookUrl = "https://elsewhere.example/webhooks/telegram";
    expect(await check()).toEqual({ ok: false, state: "webhook_mismatch", webhook_ok: false });
    hookUrl = B + "/webhooks/telegram";
    expect(await check()).toEqual({ ok: true, state: "ok", webhook_ok: true });
    reply = method => method === "getBusinessConnection" ? { ok: true, result: bc(981, true, false).business_connection } : undefined;
    expect(await check()).toMatchObject({ ok: false, state: "no_reply_right" });
    reply = method => method === "getBusinessConnection" ? { ok: true, result: bc(981, false).business_connection } : undefined;
    expect(await check()).toMatchObject({ ok: false, state: "connection_inactive" });
    reply = method => method === "getWebhookInfo" ? { ok: false } : undefined;
    expect(await check()).toMatchObject({ ok: false, state: "provider_unreachable" });
  } finally { hookUrl = prev; }
});
