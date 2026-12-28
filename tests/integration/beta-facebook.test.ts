import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker, { type Env } from "../../apps/beta/src/index.ts";
const B = "https://tob-ai-beta.example", APP = "1234567890", TOKEN = "USER-TOKEN-NOT-REAL"; let env: Env, stop: () => Promise<void>, ip = 0; const calls: { method: string; url: string }[] = [];
let me = { id: "501", name: "Dara" }, tasks: Record<string, string[] | undefined> = {}, granted: string[] = [], granular: { scope: string; target_ids?: string[] }[] = [], fields = ["messages"], uncertain = false, exchangeOk = true;
beforeAll(async () => {
  const p = await getPlatformProxy<Env>({ configPath: "apps/beta/wrangler.jsonc", persist: false }); stop = p.dispose; env = { DB: p.env.DB, META_PAGE_ID: "123", META_VERIFY_TOKEN: "v", META_APP_SECRET: "fixture", META_APP_ID: APP, FACEBOOK_LOGIN: "on" };
  for (const f of readdirSync("apps/beta/migrations").sort()) await env.DB.batch(readFileSync(`apps/beta/migrations/${f}`, "utf8").replace(/^--.*$/gm, "").split(/;\s*$/m).map((x) => x.trim()).filter(Boolean).map((x) => env.DB.prepare(x)));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url), path = u.pathname.replace("/v27.0/", ""); calls.push({ method: init.method ?? "GET", url }); if (u.hostname !== "graph.facebook.com") throw new Error("unexpected host");
    if (path === "oauth/access_token") { expect(String(init.body)).toContain("client_secret=fixture"); return exchangeOk ? Response.json({ access_token: TOKEN }) : Response.json({ error: { code: 100 } }, { status: 400 }); }
    if (path === "me") return Response.json(me); if (path === "me/permissions") return Response.json({ data: [...granted.map((permission) => ({ permission, status: "granted" })), { permission: "public_profile", status: "granted" }] });
    if (path === "debug_token") return Response.json({ data: { app_id: APP, is_valid: true, granular_scopes: granular } }); if (path === "me/accounts") return Response.json({ data: Object.entries(tasks).map(([id, t]) => ({ id, name: `Page ${id}`, tasks: t })) });
    if (path==="123/messenger_profile") return uncertain ? Response.json({error:{code:2}},{status:503}) : Response.json({data:[]});
    if (path==="123/subscribed_apps" && uncertain) return Response.json({data:[{id:APP}]});
    if (path === "123/subscribed_apps") return Response.json({ data: [{ id: APP, subscribed_fields: fields }] }); if (path === "app") return Response.json({ id: "9876543210" }); throw new Error(`unexpected ${path}`);
  });
}, 60_000);
afterAll(async () => { vi.unstubAllGlobals(); await stop?.(); }); beforeEach(() => { calls.length = 0; exchangeOk = true; me = { id: "501", name: "Dara" }; });
/** A browser: keeps cookies, sends the origin header. */
function browser() {
  const jar = new Map<string, string>(), addr = `10.0.0.${++ip}`; const go = async (method: string, path: string, body?: unknown) => {
    const r = await worker.fetch!(new Request(B + path, { method, redirect: "manual", headers: { origin: B, "cf-connecting-ip": addr, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }) as never, env, { waitUntil: () => {} } as never);
    for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(";")[0]!.split("="); if (/max-age=0/i.test(c)) jar.delete(k!); else jar.set(k!, v.join("=")); } return { s: r.status, to: r.headers.get("location"), j: (await r.clone().json().catch(() => null)) as any, raw: r }; };
  const api = (m: string, p: string, b?: unknown) => go(m, `/api${p}`, b); return { jar, go, api, back: (url: string, q = "code=ok") => go("GET", `/api/auth/facebook/callback?state=${new URL(url).searchParams.get("state")}&${q}`) };
}
const person = async (name: string) => { const b = browser(), key = (await b.api("POST", "/auth/signup", { name })).j.key as string, ws = (await b.api("POST", "/workspaces", { name, business_type: "service" })).j.id as string; return { ...b, key, ws, w: (m: string, p: string, x?: unknown) => b.api(m, `/w/${ws}${p}`, x) }; };
const count = async (t: string) => (await env.DB.prepare(`SELECT count(*) n FROM ${t}`).first<{ n: number }>())!.n;

it("stays closed until it is switched on", async () => {
  const b = browser(); env.FACEBOOK_LOGIN = undefined; expect((await b.api("GET", "/auth/facebook")).j).toEqual({ enabled: false }); expect((await b.api("POST", "/auth/facebook/start")).s).toBe(503); env.FACEBOOK_LOGIN = "on"; expect((await b.api("GET", "/auth/facebook")).j).toEqual({ enabled: true });
});
let a: Awaited<ReturnType<typeof person>>;
it("links Facebook to an existing account, then signs in to that same account", async () => {
  a = await person("existing"); const { url } = (await a.api("POST", "/me/facebook/start")).j, q = new URL(url).searchParams; expect(q.get("scope")).toBe("public_profile"); expect(q.get("redirect_uri")).toBe(`${B}/api/auth/facebook/callback`); expect((await a.back(url)).to).toBe("/app/settings?fb=linked#fb"); expect((await a.api("GET", "/me/facebook")).j.linked.name).toBe("Dara");
  const users = await count("users"), other = browser(), go = (await other.api("POST", "/auth/facebook/start")).j.url, r = await other.back(go); expect(r.to).toBe("/app?fb=ok#fb"); expect(r.raw.headers.getSetCookie().join()).toMatch(/__Host-tob_beta=[^;]+;.*HttpOnly/i); expect((await other.api("GET", "/me")).j.workspaces[0].id).toBe(a.ws); expect(await count("users")).toBe(users);
  expect((await browser().api("POST", "/auth/login", { key: a.key })).s).toBe(200); // the key keeps working
});
it("a new visitor chooses: existing account by key, or a new one", async () => {
  const old = await person("old"); me = { id: "502", name: "Sokha" }; const users = await count("users"), b = browser(); expect((await b.back((await b.api("POST", "/auth/facebook/start")).j.url)).to).toBe("/login?fb=new#fb"); expect((await b.api("GET", "/me")).s).toBe(401);
  expect((await b.api("POST", "/auth/facebook/complete", { action: "link", key: "TOB-WRONG" })).j.error).toBe("beta_key_wrong"); expect((await browser().api("POST", "/auth/facebook/complete", { action: "create" })).j.error).toBe("fb_state"); // another browser cannot finish it
  expect((await b.api("POST", "/auth/facebook/complete", { action: "link", key: old.key })).s).toBe(200); expect((await b.api("GET", "/me")).j.workspaces[0].id).toBe(old.ws); expect(await count("users")).toBe(users); expect((await b.api("POST", "/auth/facebook/complete", { action: "create" })).j.error).toBe("fb_state");
  me = { id: "503", name: "New" }; const n = browser(); await n.back((await n.api("POST", "/auth/facebook/start")).j.url); const made = await n.api("POST", "/auth/facebook/complete", { action: "create" }); expect(made.s).toBe(201); expect(made.j.key).toMatch(/^TOB-/); expect((await n.api("GET", "/me")).j.workspaces).toEqual([]);
});
it("refuses replay, another browser, cancellation, failures and account takeover", async () => {
  const b = await person("attacker"), v = browser(), u1 = (await b.api("POST", "/me/facebook/start")).j.url; expect((await v.back(u1)).to).toContain("fb=fb_state"); me = { id: "501", name: "Dara" }; expect((await b.back(u1)).to).toContain("fb=fb_already_linked"); expect((await b.back(u1)).to).toContain("fb=fb_state"); expect((await b.api("GET", "/me/facebook")).j.linked).toBeNull();
  const n = calls.length; expect((await b.back((await b.api("POST", "/me/facebook/start")).j.url, "error=access_denied")).to).toContain("fb=fb_cancelled"); expect(calls).toHaveLength(n); exchangeOk = false; expect((await b.back((await b.api("POST", "/me/facebook/start")).j.url)).to).toContain("fb=fb_failed"); expect((await a.api("POST", "/me/facebook/start")).j.error).toBe("fb_unlink_first");
});
it("the Page check separates your role from TOB AI's reach and changes nothing", async () => {
  await env.DB.prepare("INSERT INTO messenger_pages(page_id, id, workspace_id, display_name, status, last_inbound_at, created_at) VALUES ('123','c1',?,'Shop','active','2026-12-27T08:00:00.000Z','2026-12-27T00:00:00.000Z')").bind(a.ws).run(); env.META_PAGE_ACCESS_TOKEN = "SERVER-TOKEN-NOT-REAL"; const before = JSON.stringify(await env.DB.prepare("SELECT * FROM messenger_pages").all().then((r) => r.results));
  const ALL = ["MANAGE", "MESSAGING", "MODERATE"]; tasks = { "123": ALL, "124": ALL.map(t=>"PROFILE_PLUS_"+t), "125": ["ANALYZE"], "126": undefined, "127": ALL }; granted = ["pages_show_list", "pages_manage_metadata", "pages_messaging"]; granular = [{ scope: "pages_messaging", target_ids: ["123", "124", "125", "126", "999"] }];
  const { url } = (await a.w("POST", "/facebook/pages/start")).j; expect(new URL(url).searchParams.get("scope")).toBe(granted.join(",")); expect((await a.back(url)).to).toBe("/app/connections?fb=checked#fb"); const r = (await a.w("GET", "/facebook/pages")).j, p = Object.fromEntries(r.pages.map((x: any) => [x.id, x]));
  expect(p["123"]).toMatchObject({ connected: true, missing: { read: [], reply: [] }, now: { receiving: true, replying: true } }); expect(p["124"]).toMatchObject({ tasks:ALL, connected: false, now: null, missing: { read: [], reply: [] } }); expect(p["125"].missing).toEqual({ read: ["MESSAGING", "MODERATE"], reply: ["MESSAGING"] }); expect(p["126"].missing.reply).toEqual(["TASKS_UNKNOWN"]); expect(p["127"].missing.reply).toEqual(["pages_messaging"]); expect(r.hidden).toBe(1);
  expect(JSON.stringify(await env.DB.prepare("SELECT * FROM messenger_pages").all().then((x) => x.results))).toBe(before); expect(calls.filter((x) => x.method !== "GET").map((x) => new URL(x.url).pathname)).toEqual(["/v27.0/oauth/access_token"]); expect(calls.some((x) => /messages|conversations|access_token,/.test(x.url))).toBe(false);
  fields = ["feed"]; await a.back((await a.w("POST", "/facebook/pages/start")).j.url); expect((await a.w("GET", "/facebook/pages")).j.pages[0].now.receiving).toBe(false); fields = ["messages"];
  uncertain=true;
  await a.back((await a.w("POST","/facebook/pages/start")).j.url);
  expect((await a.w("GET","/facebook/pages")).j.pages[0].now).toMatchObject({receiving:null,replying:null});
  uncertain=false;
  const dump = JSON.stringify(await Promise.all(["facebook_states", "facebook_page_checks", "facebook_identities"].map((t) => env.DB.prepare(`SELECT * FROM ${t}`).all().then((x) => x.results)))); expect(dump).not.toContain("NOT-REAL");
});
it("the Page check needs the owner, a linked account and the same Facebook person", async () => {
  const b = await person("unlinked"); expect((await b.w("POST", "/facebook/pages/start")).j.error).toBe("fb_link_first"); expect((await b.api("GET", `/w/${a.ws}/facebook/pages`)).s).toBe(404); me = { id: "502", name: "Sokha" }; expect((await a.back((await a.w("POST", "/facebook/pages/start")).j.url)).to).toContain("fb=fb_other_account");
  me = { id: "777", name: "Nobody" }; expect((await a.back((await a.w("POST", "/facebook/pages/start")).j.url)).to).toContain("fb=fb_link_first"); const uid = (await b.api("GET", "/me")).j.user_id; await env.DB.prepare("INSERT INTO members VALUES (?,?,'admin')").bind(a.ws, uid).run(); expect((await b.api("GET", `/w/${a.ws}/facebook/pages`)).s).toBe(403);
});
it("removal by Meta or by the person keeps the account and the Page", async () => {
  const sign = (id: string, key = "fixture") => { const p = Buffer.from(JSON.stringify({ user_id: id, algorithm: "HMAC-SHA256" })).toString("base64url"); return `${createHmac("sha256", key).update(p).digest("base64url")}.${p}`; }, meta = (kind: string, s: string) => worker.fetch!(new Request(`${B}/webhooks/facebook/${kind}`, { method: "POST", body: new URLSearchParams({ signed_request: s }) }) as never, env, {} as never);
  expect((await meta("data-deletion", sign("501", "bad"))).status).toBe(403); expect((await a.api("GET", "/me/facebook")).j.linked).toBeTruthy(); const d = (await (await meta("data-deletion", sign("501"))).json()) as any; expect(d.url).toBe(`${B}/data-deletion?code=${d.confirmation_code}`); expect((await browser().api("GET", `/public/deletion/${d.confirmation_code}`)).j).toEqual({ status: "completed" }); expect((await browser().api("GET", `/public/deletion/${"x".repeat(12)}${"0".repeat(20)}`)).s).toBe(404);
  expect((await a.api("GET", "/me/facebook")).j.linked).toBeNull(); expect(await count("facebook_page_checks")).toBe(0); expect((await a.api("GET", "/me")).j.workspaces[0].id).toBe(a.ws); expect(await count("messenger_pages")).toBe(1);
  me = { id: "501", name: "Dara" }; await a.back((await a.api("POST", "/me/facebook/start")).j.url); expect((await a.api("DELETE", "/me/facebook")).s).toBe(200); expect((await a.api("GET", "/me/facebook")).j.linked).toBeNull(); expect(await count("messenger_pages")).toBe(1);
});
it("finds the App ID from the Page token when it is not configured", async () => { env.META_APP_ID = undefined; const b = browser(); expect(new URL((await b.api("POST", "/auth/facebook/start")).j.url).searchParams.get("client_id")).toBe("9876543210"); env.META_APP_ID = APP; });

it("rejects an account link after sign-out",async()=>{
  const u=await person("LogoutTest");
  const url=(await u.api("POST","/me/facebook/start")).j.url;
  await u.api("POST","/auth/logout");
  expect((await u.back(url)).to).toContain("fb_state");
});
