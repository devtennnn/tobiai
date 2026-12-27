import { readFileSync, readdirSync } from "node:fs";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker, { type Env } from "../../apps/beta/src/index.ts";
const B = "https://tob-ai-beta.example", PAGE = "123", PAGE_TOKEN = "PAGE-TOKEN-NOT-REAL"; let env: Env, stop: () => Promise<void>, n = 0; const calls: { url: string; auth: string | null; body: any }[] = []; let reply: () => Response | undefined = () => undefined;
const call = async (path: string, init: RequestInit = {}) => worker.fetch!(new Request(B + path, init) as never, env, { waitUntil: (p: Promise<unknown>) => void later.push(p) } as never), later: Promise<unknown>[] = [], settled = async () => { await Promise.all(later.splice(0)); };
const hook = (body: unknown, key = "fixture") => { const raw = typeof body === "string" ? body : JSON.stringify(body); return call("/webhooks/meta", { method: "POST", body: raw, headers: { "X-Hub-Signature-256": `sha256=${createHmac("sha256", key).update(raw).digest("hex")}` } }); };
const ev = (user: string, m: object, page = PAGE, at = Date.now()) => ({ id: page, time: at, messaging: [{ sender: { id: user }, recipient: { id: page }, timestamp: at, ...m }] }), msg = (user: string, mid: string, text: string, page = PAGE, at?: number) => ({ object: "page", entry: [ev(user, { message: { mid, text } }, page, at)] });
beforeAll(async () => {
  const p = await getPlatformProxy<Env>({ configPath: "apps/beta/wrangler.jsonc", persist: false }); stop = p.dispose; env = { DB: p.env.DB, META_PAGE_ID: PAGE, META_VERIFY_TOKEN: "test-only", META_APP_SECRET: "fixture" };
  for (const f of readdirSync("apps/beta/migrations").sort()) await env.DB.batch(readFileSync(`apps/beta/migrations/${f}`, "utf8").replace(/^--.*$/gm, "").split(/;\s*$/m).map((x) => x.trim()).filter(Boolean).map((x) => env.DB.prepare(x)));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => { calls.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null }); if (!String(url).startsWith("https://graph.facebook.com/v27.0/")) throw new Error("unexpected call"); const r = reply(); if (r) return r; return String(url).includes("/messenger_profile") ? Response.json({ data: [] }) : String(url).includes("/me?") ? Response.json({ name: "AROM Test" }) : Response.json({ message_id: `out.${++n}` }); });
}, 60_000);
afterAll(async () => { vi.unstubAllGlobals(); await stop?.(); }); beforeEach(() => { calls.length = 0; reply = () => undefined; delete env.META_PAGE_ACCESS_TOKEN; });
async function user(name: string) { const r = await call("/api/auth/signup", { method: "POST", headers: { origin: B, "content-type": "application/json", "cf-connecting-ip": name }, body: JSON.stringify({ name }) }), cookie = r.headers.get("set-cookie")!.split(";")[0]!; const api = async (m: string, p: string, b?: unknown) => { const x = await call(`/api${p}`, { method: m, headers: { origin: B, cookie, ...(b ? { "content-type": "application/json" } : {}) }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { s: x.status, j: (await x.json().catch(() => null)) as any }; }; const ws = (await api("POST", "/workspaces", { name, business_type: "service" })).j.id as string; return { ws, w: (m: string, p: string, b?: unknown) => api(m, `/w/${ws}${p}`, b) }; }
/** What the operator does after recognising the owner's claim code. */
const approve = (code: string) => env.DB.prepare("INSERT INTO messenger_pages(page_id, id, workspace_id, status, created_at) SELECT ?, ?, workspace_id, 'active', ? FROM messenger_claims WHERE code = ?").bind(PAGE, crypto.randomUUID(), new Date().toISOString(), code).run();
const first = async (u: Awaited<ReturnType<typeof user>>) => (await u.w("GET", `/conversations/${(await u.w("GET", "/conversations")).j.conversations[0].id}`)).j;

it("verifies the challenge and refuses forged, malformed or unconfigured calls", async () => {
  const get = (t: string) => call(`/webhooks/meta?hub.mode=subscribe&hub.challenge=456&hub.verify_token=${t}`); expect(await (await get("test-only")).text()).toBe("456"); expect((await get("wrong")).status).toBe(403);
  expect((await hook(msg("9", "x", "hi"), "bad")).status).toBe(403); expect((await hook("{")).status).toBe(400); const keep = env.META_APP_SECRET; env.META_APP_SECRET = undefined; expect((await get("test-only")).status).toBe(503); env.META_APP_SECRET = keep;
});
it("claiming grants nothing; nothing is stored until the Page is approved", async () => {
  const thief = await user("thief"); expect((await thief.w("POST", "/connections/messenger/claim")).j.code).toMatch(/^MS-/); expect((await hook(msg("900", "early.1", "PRIVATE TEXT"))).status).toBe(200); expect((await env.DB.prepare("SELECT count(*) n FROM entities WHERE data LIKE '%PRIVATE TEXT%'").first<{ n: number }>())!.n).toBe(0); expect((await thief.w("GET", "/conversations")).j.conversations).toHaveLength(0);
});
let u: Awaited<ReturnType<typeof user>>;
it("puts Page messages in the approved inbox once, never answers, and says replies need a token", async () => {
  u = await user("arom"); const { code } = (await u.w("POST", "/connections/messenger/claim")).j; await approve(code); expect((await u.w("GET", "/connections")).j).toMatchObject({ messenger: null, connections: [{ provider: "messenger", status: "active", automation_enabled: false }] });
  await u.w("PUT", "/agent", { ...(await u.w("GET", "/agent")).j, mode: "auto" }); const both = { object: "page", entry: [...msg("901", "m.1", "សួស្តី").entry, ...msg("901", "m.2", "នៅទេ?").entry, ...msg("901", "other.1", "wrong page", "124").entry] }; await hook(both); await hook(both);
  const d = await first(u); expect(d.messages.map((m: any) => m.body)).toEqual(["សួស្តី", "នៅទេ?"]); expect(d.suggestion).toBeNull(); expect(d.conversation).toMatchObject({ provider: "messenger", blocked: "messenger_receive_only", connection_name: "Facebook Page" }); expect(JSON.stringify(d)).not.toContain("chat_id"); expect(calls).toHaveLength(0);
  const b = await user("other"); expect((await b.w("GET", "/conversations")).j.conversations).toHaveLength(0); expect((await b.w("POST", "/connections/messenger/claim")).j.error).toBe("page_already_claimed"); expect((await b.w("POST", `/conversations/${d.conversation.id}/messages`, { body: "x", client_key: "12345678" })).s).toBe(404);
});
it("staff reply once, only to an allowed test chat, with receipts and outside replies", async () => {
  env.META_PAGE_ACCESS_TOKEN = PAGE_TOKEN; let d = await first(u); const id = d.conversation.id, say = (k: string, body = "ជំរាបសួរ") => u.w("POST", `/conversations/${id}/messages`, { body, client_key: `key-${k}-0000` }); expect((await say("a")).j.error).toBe("test_account_required"); expect(calls).toHaveLength(0); await u.w("POST", `/conversations/${id}/allow-send`, { allow: true });
  expect((await say("b")).j.message.status).toBe("accepted"); await say("b"); expect(calls).toHaveLength(1); expect(calls[0]).toMatchObject({ auth: `Bearer ${PAGE_TOKEN}`, body: { recipient: { id: "901" }, messaging_type: "RESPONSE", message: { text: "ជំរាបសួរ" } } }); expect(calls[0]!.url).not.toContain(PAGE_TOKEN);
  await hook({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PAGE }, recipient: { id: "901" }, timestamp: Date.now(), message: { mid: "out.1", text: "ជំរាបសួរ", is_echo: true } }] }] }); await hook({ object: "page", entry: [ev("901", { read: { watermark: Date.now() + 1000 } })] }); d = await first(u); expect(d.messages).toHaveLength(3); expect(d.messages[2].read_at).toBeTruthy();
  await hook({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PAGE }, recipient: { id: "901" }, timestamp: Date.now(), message: { mid: "human.1", text: "ពី Page", is_echo: true } }] }] }); expect((await first(u)).messages.at(-1)).toMatchObject({ sender: "external_staff", body: "ពី Page" });
});
it("closed window, lost answers and bad tokens fail safely", async () => {
  env.META_PAGE_ACCESS_TOKEN = PAGE_TOKEN; await hook(msg("902", "old.1", "old", PAGE, Date.now() - 25 * 3600_000)); const id = (await u.w("GET", "/conversations")).j.conversations[0].id, say = (k: string) => u.w("POST", `/conversations/${id}/messages`, { body: "hi", client_key: `z-${k}-000000` }); await u.w("POST", `/conversations/${id}/allow-send`, { allow: true }); expect((await say("a")).j.error).toBe("window_closed"); await hook(msg("902", "new.1", "new"));
  reply = () => { throw new Error("timeout"); }; expect((await say("b")).j.message.status).toBe("unknown"); const c = calls.length; await say("b"); expect(calls).toHaveLength(c); reply = () => Response.json({ error: { code: 190 } }, { status: 400 }); expect((await say("c")).j.message).toMatchObject({ status: "failed", error_code: "token_expired" }); const conn = (await u.w("GET", "/connections")).j.connections[0]; expect(conn.status).toBe("error");
  const refuse = async (r: () => Response | undefined) => { reply = r; return (await u.w("POST", `/connections/${conn.id}/check`)).j.state; }; const bad = (code: number) => () => Response.json({ error: { code } }, { status: 400 });
  expect(await refuse(bad(190))).toBe("token_malformed"); env.META_PAGE_ACCESS_TOKEN = " EAAfixtureOnly\n"; expect(await refuse(bad(190))).toBe("token_expired"); expect(await refuse(bad(10))).toBe("permission_missing"); expect(await refuse(bad(100))).toBe("token_rejected"); expect(await refuse(() => (calls.at(-1)!.url.includes("appsecret_proof") ? bad(100)()   : Response.json({ data: [] })))).toBe("app_secret_mismatch"); expect(calls.at(-1)!.auth).toBe("Bearer EAAfixtureOnly");
  reply = () => (calls.at(-1)!.url.includes("/me/messenger_profile") ? Response.json({ data: [] }) : bad(100)()); expect((await u.w("POST", `/connections/${conn.id}/check`)).j.state).toBe("wrong_page_token"); reply = () => undefined; expect((await u.w("POST", `/connections/${conn.id}/check`)).j.ok).toBe(true); expect((await u.w("GET", "/connections")).j.connections[0]).toMatchObject({ status: "active", display_name: "AROM Test" }); expect(await refuse(() => (calls.at(-1)!.url.includes("me?fields=name") ? bad(100)() : undefined))).toBe("ok"); // a token without pages_read_engagement is fine
  await u.w("DELETE", `/connections/${conn.id}`); await hook(msg("903", "gone.1", "after disconnect")); expect((await u.w("GET", "/conversations")).j.conversations).toHaveLength(2);
});
it("prepares one draft for an allowed test chat, and never sends it", async () => {
  const d = await user("draft"); await env.DB.prepare("DELETE FROM messenger_pages").run(); await approve((await d.w("POST", "/connections/messenger/claim")).j.code); env.META_PAGE_ACCESS_TOKEN = PAGE_TOKEN; await d.w("POST", "/faqs", { question: "មានចំណតឡានទេ?", answer: "មានបង។", keywords: ["ចំណតឡាន"], approved: true });
  await hook(msg("950", "d.1", "មានចំណតឡានទេ?")); await settled(); let x = await first(d); const id = x.conversation.id; expect(x.suggestion).toBeNull(); // not allowed yet: nothing goes to an AI
  await d.w("POST", `/conversations/${id}/allow-send`, { allow: true }); await hook(msg("950", "d.2", "សួស្តី")); await hook(msg("950", "d.3", "មានចំណតឡានទេ?")); await settled(); x = await first(d); expect(x.suggestion.body).toBe("មានបង។"); expect(x.conversation).toMatchObject({ handler: "ai", needs_staff: true, staff_reason: "draft_ready" }); expect(x.messages.filter((m: any) => m.direction === "out")).toHaveLength(0); expect(calls).toHaveLength(0);
  const stale = await d.w("POST", `/conversations/${id}/messages`, { body: "old", suggestion_id: crypto.randomUUID(), client_key: "old-draft-1" });
  expect(stale.s).toBe(409); expect(calls).toHaveLength(0);
  await d.w("POST", `/conversations/${id}/messages`, { body: x.suggestion.body, suggestion_id: x.suggestion.id, client_key: "draft-key-1" }); expect(calls).toHaveLength(1); await hook(msg("950", "d.4", "ខ្ញុំផ្ទេរលុយហើយ")); await settled(); expect((await first(d)).suggestion.reason).toBe("payment");
  await hook(msg("950", "d.5", "មានចំណតឡានទេ?")); await d.w("POST", `/conversations/${id}/takeover`); await settled(); expect((await first(d)).suggestion).toBeNull(); await hook(msg("950", "d.6", "មានចំណតឡានទេ?")); await settled(); expect((await first(d)).suggestion).toBeNull(); // taken over
  await d.w("POST", `/conversations/${id}/resume`); await d.w("PUT", "/agent", { ...(await d.w("GET", "/agent")).j, mode: "manual" }); await hook(msg("950", "d.7", "មានចំណតឡានទេ?")); await settled(); expect((await first(d)).suggestion).toBeNull(); expect(calls).toHaveLength(1);
}, 60_000);
it("listens to voice messages from allowed test chats only", async () => {
  const d = await user("voice"); await env.DB.prepare("DELETE FROM messenger_pages").run(); await approve((await d.w("POST", "/connections/messenger/claim")).j.code); env.META_PAGE_ACCESS_TOKEN = PAGE_TOKEN; env.GEMINI_API_KEY = "not-real"; await d.w("POST", "/faqs", { question: "មានចំណតឡានទេ?", answer: "មានបង។", keywords: ["ចំណតឡាន"], approved: true });
  const seen: string[] = [], asked: any[] = [], usual = globalThis.fetch; let words = "ខ្ញុំផ្ទេរលុយហើយ", file: () => Response = () => new Response(new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypmp42data")]));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => { seen.push(new URL(url).hostname); if (url.startsWith("https://generativelanguage.googleapis.com/")) { const b = JSON.parse(String(init.body)); if (!b.contents[0].parts[0].inlineData) return new Response("{}", { status: 400 }); asked.push(b); return Response.json({ candidates: [{ content: { parts: [{ text: words }] } }] }); } if (url.startsWith("https://cdn.fbsbx.com/")) return file(); throw new Error("unexpected call"); });
  try {
    const say = async (mid: string, url = "https://cdn.fbsbx.com/v/audioclip.mp4?oh=1") => { await hook({ object: "page", entry: [ev("960", { message: { mid, attachments: [{ type: "audio", payload: { url } }] } })] }); await settled(); return first(d); };
    let x = await say("v.1"); const id = x.conversation.id; expect(seen).toEqual([]); expect((await d.w("POST", `/conversations/${id}/transcribe`, { message_id: x.messages[0].id })).j.error).toBe("test_account_required"); expect(seen).toEqual([]);
    await d.w("POST", `/conversations/${id}/allow-send`, { allow: true }); x = await say("v.2"); expect(x.messages.map((m: any) => m.transcript)).toEqual([words, words]); expect(x.messages[1].body).toBe(""); expect(x.suggestion.reason).toBe("payment"); expect(asked[0].contents[0].parts[0].inlineData.mimeType).toBe("audio/mp4"); expect(x.messages.filter((m: any) => m.direction === "out")).toHaveLength(0);
    const before = seen.length; x = await say("v.3", "https://evil.example/fbsbx.com"); expect(x.messages.at(-1).transcript_error).toBe("audio_unavailable"); expect(x.suggestion.reason).toBe("attachment"); expect(seen).toHaveLength(before);
    words = "NO_SPEECH"; x = await say("v.4"); expect(x.messages.at(-1).transcript_error).toBe("audio_unclear"); words = "សួស្តី"; expect((await d.w("POST", `/conversations/${id}/transcribe`, { message_id: x.messages.at(-1).id })).s).toBe(200); expect((await first(d)).messages.at(-1).transcript).toBe("សួស្តី");
    file = () => new Response("<html>expired</html>"); expect((await say("v.5")).messages.at(-1).transcript_error).toBe("audio_unavailable"); file = () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }); expect((await say("v.6")).messages.at(-1).transcript_error).toBe("audio_unavailable");
    await d.w("POST", `/conversations/${id}/takeover`); const n = seen.length; expect((await say("v.7")).messages.at(-1).transcript).toBeUndefined(); expect(seen).toHaveLength(n);
  } finally { vi.stubGlobal("fetch", usual); delete env.GEMINI_API_KEY; }
}, 60_000);

it("isolates live Playground knowledge and starts without industry fixtures", async () => {
  const a = await user("StudioOne"), b = await user("StudioTwo");
  const counts = async (client: typeof a) => (await client.w("GET","/playground")).j;
  expect((await a.w("GET","")).j.is_demo).toBe(false);
  expect(await counts(a)).toMatchObject({name:"StudioOne",faqs:0,items:0,facts:0});
  const question = "What is included?";
  for (const [company,answer] of [[a,"Design"],[b,"Training"]] as const) {
    await company.w("POST","/faqs",{question,answer,keywords:[],approved:true});
    await company.w("POST","/faqs",{question:"Hidden",answer:"Private",keywords:[],approved:false});
    expect((await counts(company)).faqs).toBe(1);
    if (company === a) expect((await counts(b)).faqs).toBe(0);
  }
  for (const [company,reply] of [[a,"Design"],[b,"Training"]] as const)
    expect((await company.w("POST","/playground",{message:question})).j).toMatchObject({reply,source:"verified_fact"});
});

it("accounts for AI reservations per business and leaves blocked or unused calls uncharged", async () => {
  const { aiFor, quotaFor } = await import("../../apps/beta/src/draft.ts");
  const a = await user("QuotaStudio"), b = await user("QuotaShop");
  const config = { ...env, GEMINI_API_KEY:"mock", GEMINI_CALLS_PER_DAY:"2", GEMINI_CALLS_PER_WORKSPACE:"1" };
  await env.DB.prepare("DELETE FROM rate_limits WHERE key = 'gemini'").run();
  const settings = (await a.w("GET","/agent")).j;
  expect((await a.w("PUT","/agent",{...settings,mode:"auto"})).s).toBe(422);
  env.GEMINI_API_KEY = "mock";
  try {
    await a.w("POST","/playground",{message:"hello"});
    expect((await a.w("GET","/billing")).j.quota).toMatchObject({used:0,limit:50,configured:true});
  } finally { delete env.GEMINI_API_KEY; }
  const results = await Promise.all([aiFor(config,a.ws),aiFor(config,a.ws)]);
  expect(results.filter(x=>x.name!=="demo-rules")).toHaveLength(1);
  expect(await quotaFor(config,b.ws)).toMatchObject({used:0,service_full:false});
  await aiFor(config,b.ws);
  expect(await quotaFor(config,a.ws)).toMatchObject({used:1,limit:1,service_full:true});
  expect((await aiFor(config,"third")).name).toBe("demo-rules");
  expect((await quotaFor(config,"third")).used).toBe(0);
});
