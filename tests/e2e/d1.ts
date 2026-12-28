/** Public registration test: real Worker and D1 (workerd, local). Build first: `npm run build:d1 && npx tsx tests/e2e/d1.ts` */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
const dir = mkdtempSync(join(tmpdir(), "tob-d1-")), OUT = process.env.SHOTS ?? dir, B = "http://localhost:8791", opt = { cwd: "apps/beta", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } }; mkdirSync(OUT, { recursive: true });
const W = "../../node_modules/wrangler/bin/wrangler.js"; execFileSync(process.execPath, [W, "d1", "migrations", "apply", "DB", "--local", "--persist-to", dir], { ...opt, stdio: "ignore" });
const dev = spawn(process.execPath, [W, "dev", "--port", "8791", "--persist-to", dir], { ...opt, stdio: "ignore", detached: true });
let up = false; for (let i = 0; i < 60 && !up; i++) { await new Promise((r) => setTimeout(r, 500)); up = await fetch(`${B}/api/health`).then((r) => r.ok, () => false); }
let n = 0; const fails: string[] = [], ok = (c: unknown, m: string) => { n++; if (!c) { fails.push(m); console.error("  ✗", m); } }; ok(up, "worker starts");
const req = async (cookie: string, method: string, path: string, body?: unknown, h: Record<string, string> = {}) => { const r = await fetch(`${B}/api${path}`, { method, headers: { origin: B, cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...h }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); return { s: r.status, j: (await r.json().catch(() => null)) as any, c: r.headers.get("set-cookie") ?? "" }; };
const join_ = async (name: string) => { const r = await req("", "POST", "/auth/signup", { name }); return { key: r.j.key as string, cookie: r.c.split(";")[0]!, raw: r.c }; };
async function api() {
  const hook = (h: Record<string, string>) => fetch(`${B}/webhooks/telegram`, { method: "POST", headers: h, body: "{}" }).then((r) => r.status); ok([403, 503].includes(await hook({})) && [403, 503].includes(await hook({ "x-telegram-bot-api-secret-token": "wrong" })), "webhook route is served by the Worker and refuses callers");
  ok((await req("", "POST", "/auth/signup", { name: "  " })).s === 422, "empty name refused"); ok((await req("", "GET", "/me")).s === 401, "no session refused"); const a = await join_("A"), b = await join_("B");
  ok(/^TOB(-[A-Z0-9]{5}){5}$/.test(a.key) && /HttpOnly/i.test(a.raw) && /Secure/i.test(a.raw) && /SameSite=Strict/i.test(a.raw), "key format and cookie flags"); ok((await req(a.cookie, "POST", "/workspaces", { name: "x", business_type: "hotel" }, { origin: "https://evil.example" })).s === 403, "foreign origin refused");
  const wa = (await req(a.cookie, "POST", "/workspaces", { name: "Hotel A", business_type: "hotel" })).j.id, wb = (await req(b.cookie, "POST", "/workspaces", { name: "Hotel B", business_type: "hotel" })).j.id, A = (m: string, p: string, x?: unknown) => req(a.cookie, m, `/w/${wa}${p}`, x);
  for (const [m, p, x] of [["GET", "", undefined], ["GET", "/faqs", undefined], ["PATCH", "", { name: "hacked" }], ["POST", "/faqs", { question: "q", answer: "a" }], ["POST", "/deletion", { confirm_name: "Hotel B" }]] as const) ok((await req(a.cookie, m, `/w/${wb}${p}`, x)).s === 404, `tenant isolation ${m} ${p}`);
  // 12 writers at once: optimistic versioning must not lose any accepted write
  const w = await Promise.all(Array.from({ length: 12 }, (_, i) => A("POST", "/faqs", { question: `q${i}`, answer: `a${i}`, approved: true }))), good = w.filter((x) => x.s === 200).length, list = (await A("GET", "/faqs")).j.faqs; ok(good > 0 && list.length === good && w.every((x) => x.s === 200 || x.s === 409), `no lost writes (${good} accepted, ${list.length} stored)`);
  ok((await A("POST", "/products", { kind: "room", name: "Deluxe", price_minor: -5, currency: "USD" })).s === 422, "invalid price refused"); ok((await A("PUT", "/agent", { mode: "auto" })).s === 422, "partial agent refused"); ok([403, 503].includes((await A("POST", "/connections/meta/start")).s), "no channel connection in beta");
  await A("POST", "/products", { kind: "room", name: "Deluxe", price_minor: 4000, currency: "USD", capacity: 2 }); const c = (await A("POST", "/conversations", { name: "Guest", channel: "telegram", body: "កក់ Deluxe 5/1 2 យប់ 2 នាក់" })).j.id, d = (await A("GET", `/conversations/${c}`)).j; ok(d.suggestion.body.includes("$80"), "booking summary from saved price");
  await A("POST", `/conversations/${c}/messages`, { body: d.suggestion.body, suggestion_id: d.suggestion.id, client_key: "client-key-1" }); await A("POST", `/conversations/${c}/messages`, { body: d.suggestion.body, client_key: "client-key-1" }); ok((await A("GET", `/conversations/${c}`)).j.messages.length === 2, "double send ignored");
  await A("POST", `/conversations/${c}/simulate`, { body: "យល់ព្រម" }); ok((await A("GET", "/orders")).j.orders.length === 1, "one order request saved"); ok((await A("GET", "/analytics")).j.messages.inbound === 2, "analytics from saved data");
  const again = await req("", "POST", "/auth/login", { key: a.key.toLowerCase().replaceAll("-", " ") }); ok(again.s === 200 && (await req(again.c.split(";")[0]!, "GET", "/me")).j.workspaces[0].name === "Hotel A", "key works on another device"); ok((await req("", "POST", "/auth/login", { key: "TOB-AAAAA" })).s === 401, "bad key refused");
  await req(a.cookie, "POST", "/auth/logout"); ok((await req(a.cookie, "GET", "/me")).s === 401, "logout ends the session"); let last = 0; for (let i = 0; i < 25; i++) last = (await req("", "POST", "/auth/login", { key: "x" })).s; ok(last === 429, "login is rate limited");
}
async function ui() {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }), p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage(); p.setDefaultTimeout(10_000); p.on("pageerror", (e) => ok(false, `page error ${e.message}`)); p.on("console", (m) => m.type() === "error" && !/status of 4/.test(m.text()) && ok(false, `console ${m.text().slice(0, 700).replaceAll("\n", " ")}`));
  try {
    await p.route("**/api/auth/facebook", route=>route.fulfill({json:{enabled:true}}));
    await p.goto(`${B}/login`);
    await p.getByRole("button",{name:"ចូលដោយ Facebook"}).waitFor();
    ok(await p.getByRole("button",{name:"ចូលដោយ Facebook"}).isVisible(),"Facebook login is available beside the key");
    await p.unroute("**/api/auth/facebook");
    await p.goto(`${B}/signup`); await p.getByRole("button",{name:/បង្កើតគណនីដោយប្រើសោ/}).click(); await p.getByLabel("ឈ្មោះ").fill("សាក"); ok(await p.locator("form input").count() === 1, "only a name is required"); await p.getByRole("button", { name: "បង្កើតគណនី" }).click(); await p.getByText("រក្សាទុកសោរបស់អ្នក").waitFor(); await p.screenshot({ path: join(OUT, "d1-key.png") }); await p.getByRole("button", { name: /ខ្ញុំរក្សាទុកហើយ/ }).click();
    await p.getByLabel("ឈ្មោះអាជីវកម្ម").fill("សណ្ឋាគារសាក"); await p.getByRole("button", { name: "បង្កើត និងបន្ត" }).click(); await p.getByText("2. បុគ្គលិកលក្ខណៈ AI").waitFor(); for (const step of ["3.", "4.", "5.", "6."]) { await p.getByRole("button", { name: "បន្ត", exact: true }).click(); await p.locator("h2", { hasText: step }).waitFor(); }
    ok(await p.getByRole("button",{name:"បើកការឆ្លើយស្វ័យប្រវត្តិ"}).count() === 0, "no unavailable mode at onboarding");
    await p.getByRole("button", { name: /AI ព្រាង/ }).click(); await p.getByRole("button", { name: "ទៅផ្ទាំងគ្រប់គ្រង" }).click(); await p.locator(".greet").waitFor();
    await p.goto(`${B}/app/billing`); await p.getByText("កូតា AI ថ្ងៃនេះ").waitFor();
    ok(await p.getByText("0 / 50",{exact:true}).count() === 1,"live workspace shows daily usage");
    await p.goto(`${B}/app/playground`); await p.getByText(/អាជីវកម្មនេះមិនទាន់មានព័ត៌មាន/).waitFor();
    ok(await p.getByText("មានចំណតឡានទេ?").count() === 0, "empty workspace has no example questions");
    await p.goto(`${B}/app/knowledge`); await p.getByRole("button", { name: "បន្ថែមសំណួរ" }).click(); await p.locator("dialog [name=question]").fill("មានចំណតឡានទេ?"); await p.locator("dialog [name=answer]").fill("មានបង។"); await p.locator("dialog [name=keywords]").fill("ចំណតឡាន"); await p.locator("dialog .btn").first().click(); await p.locator("dialog").waitFor({ state: "detached" }); await p.reload(); await p.getByText("មានបង។").waitFor();
    await p.goto(`${B}/app/inbox`); await p.getByRole("button", { name: "អតិថិជនសាក" }).click(); await p.locator("dialog [name=body]").fill("មានចំណតឡានទេ?"); await p.locator("dialog .btn").click(); await p.locator(".suggest textarea").waitFor(); ok((await p.locator(".suggest textarea").inputValue()) === "មានបង។", "draft uses the saved FAQ"); await p.reload(); await p.locator(".suggest textarea").waitFor(); await p.screenshot({ path: join(OUT, "d1-inbox.png") });
    await p.goto(`${B}/app/knowledge`);
    await p.getByRole("button", { name: "បន្ថែមសំណួរ" }).click();
    await p.locator("dialog [name=question]").fill("មានចំណតឡានទេ?");
    await p.locator("dialog [name=answer]").fill("អត់មានទេ។");
    await p.locator("dialog .btn").first().click();
    await p.locator("dialog").waitFor({state:"detached"});
    const conflicts = p.getByText(/សំណួរនេះមានចម្លើយអនុម័តខុសគ្នា/);
    await conflicts.first().waitFor();
    ok(await conflicts.count() === 2, "both conflicting approvals are marked");
    await p.goto(`${B}/app/connections`); await p.getByText("ជំហាន 2៖ ពិនិត្យសិទ្ធិ Page").waitFor(); ok(await p.getByRole("button", { name: "ទៅជំហាន 1" }).count() === 1, "the Page check asks for a linked account first"); await p.getByRole("button", { name: "ទៅជំហាន 1" }).click(); await p.getByText("ជំហាន 1៖ ចូល TOB AI ដោយ Facebook").waitFor(); ok(await p.getByRole("button", { name: "ភ្ជាប់ Facebook ទៅគណនីនេះ" }).count() === 0, "no Facebook button before it is set up");
    for (const r of ["", "inbox", "customers", "products", "orders", "agent", "knowledge", "playground", "analytics", "connections", "billing", "settings"]) { await p.goto(`${B}/app/${r}`); await p.locator(".page, .inbox").waitFor(); await p.waitForLoadState("networkidle"); await p.locator(".skeleton").first().waitFor({state:"hidden"}); ok(!(await p.locator("[role=alert], .skeleton").count()), `/app/${r} loads`); ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `/app/${r} fits`); }
    await p.route("**/api/me/facebook",route=>route.fulfill({json:{enabled:true,linked:{name:"Test owner",linked_at:new Date().toISOString()}}}));
    await p.route("**/api/w/*/facebook/pages",route=>route.fulfill({json:{checked_at:new Date().toISOString(),connected_listed:true,pages:[
      {name:"Sample Page",id:"124",tasks:["MESSAGING"],connected:true,scopes:["pages_messaging","pages_manage_metadata"],missing:{read:[],reply:[]},now:{receiving:null,replying:null,webhook_fields:null}}
    ]}}));
    await p.goto(`${B}/app/connections`);
    await p.getByText("Page ID · 124").waitFor();
    ok(await p.getByText("មិនទាន់ផ្ទៀងផ្ទាត់",{exact:true}).count()===2,"inconclusive checks stay unverified");
    ok(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),"Facebook report fits mobile");
  } catch (e) { await p.screenshot({ path: join(OUT, "d1-fail.png") }); ok(false, `ui: ${(e as Error).message.slice(0, 300)}`); } await b.close();
}
if (up) { await ui(); await api().catch((e) => ok(false, `api: ${e.message}`)); }
process.kill(-dev.pid!, "SIGTERM"); console.log(`${n} checks, ${fails.length} failed`); process.exit(fails.length ? 1 : 0);
