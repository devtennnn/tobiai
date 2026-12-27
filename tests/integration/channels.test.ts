import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { rulesProvider } from "@tob/shared";
import { dispatch } from "../../apps/api/src/dispatch.ts";
import { maintain } from "../../apps/api/src/jobs.ts";
import { META, TG, conversations, detail, metaMsg, metaPost, tenant, tgMsg, tgPost, world, type World } from "../support/harness.ts";
let w: World, n = 100; const next = () => String(++n);
beforeAll(async () => { w = await world("tob_test_channels"); }); afterAll(() => w.close());
beforeEach(() => { w.respond(() => undefined); w.setAi(rulesProvider); w.env.OUTBOUND_MODE = "live"; w.calls.length = 0; });

describe("webhook security", () => {
  it("answers Meta's challenge only with the right token", async () => {
    const q = (t: string) => w.raw(`/webhooks/meta?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`, {});
    expect(await (await q(META.verify)).text()).toBe("42"); expect((await q("bad")).status).toBe(403);
  });
  it("rejects bad signatures before parsing, and unknown pages without storing", async () => {
    expect((await metaPost(w, metaMsg("x", "u", "m", "hi"), "sha256=00")).status).toBe(403); expect((await tgPost(w, {}, "wrong")).status).toBe(403);
    const [b] = await w.sql`select count(*)::int n from webhook_receipts`; expect((await metaPost(w, metaMsg("unknown", "u", "m", "hi"))).status).toBe(200);
    expect((await w.sql`select count(*)::int n from webhook_receipts`)[0]!.n).toBe(b!.n);
  });
  it("rejects oversized payloads", async () => expect((await metaPost(w, metaMsg("x", "u", "m", "a".repeat(1_100_000)))).status).toBe(413));
});

describe("both channels share one pipeline", () => {
  it("routes batches to the right tenant, dedupes replays, drafts by default, keeps notes internal", async () => {
    const [pa, pb] = [next(), next()], a = await tenant(w, `a${pa}`, { page: `P${pa}` }), b = await tenant(w, `b${pb}`, { page: `P${pb}` });
    const batch = { object: "page", entry: [...metaMsg(`P${pa}`, "ua", "mid.a", "មានចំណតឡានទេ?").entry, ...metaMsg(`P${pb}`, "ub", "mid.b", "សួស្តី").entry] };
    await metaPost(w, batch); await metaPost(w, batch); await w.drain(); await metaPost(w, batch); await w.drain();
    const ca = await conversations(w, a), cb = await conversations(w, b); expect(ca).toHaveLength(1); expect(cb).toHaveLength(1);
    const d = await detail(w, a, ca[0].id); expect(d.messages).toHaveLength(1); expect(d.suggestion.body).toContain("ចំណតឡាន"); expect(w.sends()).toHaveLength(0); // copilot never sends by itself
    await w.api(a.user, "POST", `/w/${a.ws}/conversations/${ca[0].id}/notes`, { body: "SECRET NOTE" });
    const s = await w.api(a.user, "POST", `/w/${a.ws}/conversations/${ca[0].id}/messages`, { body: d.suggestion.body, client_key: "key-00001", suggestion_id: d.suggestion.id });
    expect(s.json.message.status).toBe("accepted"); expect(w.sends()).toHaveLength(1); expect(JSON.stringify(w.calls)).not.toContain("SECRET NOTE");
    await w.api(a.user, "POST", `/w/${a.ws}/conversations/${ca[0].id}/messages`, { body: d.suggestion.body, client_key: "key-00001" }); expect(w.sends()).toHaveLength(1); // same key: no second send
    expect((await detail(w, a, ca[0].id)).conversation.handler).toBe("ai");
    // delivery evidence, then our own echo
    await metaPost(w, { object: "page", entry: [{ id: `P${pa}`, messaging: [{ sender: { id: "ua" }, recipient: { id: `P${pa}` }, timestamp: Date.now(), read: { watermark: Date.now() + 1000 } }] }] }); await w.drain();
    expect((await detail(w, a, ca[0].id)).messages[1].read_at).toBeTruthy();
  });
  it("auto answers approved questions once on Telegram and counts one AI reply", async () => {
    const id = next(), t = await tenant(w, `t${id}`, { tg: id, mode: "auto" });
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9001, 1, "មានចំណតឡានទេ?") }, TG.secret, 50_001); await tgPost(w, { business_message: tgMsg(`bc${id}`, 9001, 1, "មានចំណតឡានទេ?") }, TG.secret, 50_001); await w.drain();
    expect(await w.sql`select 1 from job_outbox where workspace_id = ${t.ws} and kind = 'channel_event'`).toHaveLength(1);
    expect(w.sends()).toHaveLength(1); expect(w.sends()[0]!.body).toMatchObject({ business_connection_id: `bc${id}`, chat_id: 9001 });
    expect((await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.usage.live).toBe(1);
    const [c] = await conversations(w, t); expect((await detail(w, t, c.id)).messages.map((m: any) => m.status)).toEqual(["received", "accepted"]);
  });
  it("a burst gets one reply; own echoes and owner messages never trigger the AI", async () => {
    const id = next(), t = await tenant(w, `burst${id}`, { tg: id, mode: "auto" }), bc = `bc${id}`;
    for (let i = 1; i <= 4; i++) await tgPost(w, { business_message: tgMsg(bc, 9002, i, i === 4 ? "មាន wifi ទេ" : "សួស្តី") }); await w.drain(); expect(w.sends()).toHaveLength(1); expect(w.sends()[0]!.body.text).toContain("WiFi");
    await tgPost(w, { business_message: tgMsg(bc, 9002, 1001, w.sends()[0]!.body.text, 777, { sender_business_bot: { id: 777 } }) }); await w.drain(); expect(w.sends()).toHaveLength(1);
    await tgPost(w, { business_message: tgMsg(bc, 9002, 60, "ខ្ញុំឆ្លើយដោយខ្លួនឯង", Number(id)) }); await tgPost(w, { business_message: tgMsg(bc, 9002, 61, "មាន wifi ទេ") }); await w.drain();
    const [c] = await conversations(w, t); expect(c.handler).toBe("human"); expect(w.sends()).toHaveLength(1);
    await w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/resume`); await w.drain(); expect(w.sends()).toHaveLength(1); // resume alone sends nothing
    await tgPost(w, { business_message: tgMsg(bc, 9002, 62, "មាន wifi ទេ") }); await w.drain(); expect(w.sends()).toHaveLength(2);
  });
  it("edits update text without a second reply; deletions remove content", async () => {
    const id = next(), t = await tenant(w, `edit${id}`, { tg: id, mode: "auto" }), bc = `bc${id}`;
    await tgPost(w, { business_message: tgMsg(bc, 9003, 1, "មាន wifi ទេ") }); await w.drain(); expect(w.sends()).toHaveLength(1);
    await tgPost(w, { edited_business_message: tgMsg(bc, 9003, 1, "មានចំណតឡានទេ?") }); await w.drain(); expect(w.sends()).toHaveLength(1);
    await tgPost(w, { deleted_business_messages: { business_connection_id: bc, chat: { id: 9003 }, message_ids: [1] } }); await w.drain();
    const [c] = await conversations(w, t), d = await detail(w, t, c.id); expect(d.messages[0]).toMatchObject({ body: "" }); expect(d.messages[0].deleted_at).toBeTruthy();
  });
});

describe("policy details from provider docs", () => {
  it("discloses automation at the start and again after a human replied, not on every message", async () => {
    const id = next(), t = await tenant(w, `disc${id}`, { tg: id, mode: "auto" }), say = async (n: number, from = 9030) => { await tgPost(w, { business_message: tgMsg(`bc${id}`, 9030, n, "មាន wifi ទេ", from) }); await w.drain(); };
    await say(1); await say(2); expect(w.sends().map((s) => s.body.text.startsWith("🤖"))).toEqual([true, false]);
    await say(3, Number(id)); const [c] = await conversations(w, t); await w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/resume`); await say(4); expect(w.sends()).toHaveLength(3); expect(w.sends()[2]!.body.text).toMatch(/^🤖/);
  });
  it("answers the newest message when webhooks arrive out of order, and never answers bots", async () => {
    const id = next(), t = await tenant(w, `ord${id}`, { tg: id, mode: "auto" }), late = { ...tgMsg(`bc${id}`, 9031, 1, "មានចំណតឡានទេ?"), date: Math.floor(Date.now() / 1000) - 60 };
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9031, 2, "មាន wifi ទេ") }); await tgPost(w, { business_message: late }); await w.drain(); expect(w.sends()).toHaveLength(1); expect(w.sends()[0]!.body.text).toContain("WiFi");
    const [c] = await conversations(w, t); expect((await detail(w, t, c.id)).messages[0].body).toBe("មានចំណតឡានទេ?");
    await tgPost(w, { business_message: { ...tgMsg(`bc${id}`, 9032, 5, "មាន wifi ទេ"), from: { id: 9032, first_name: "Bot", is_bot: true } } }); await w.drain(); expect(w.sends()).toHaveLength(1);
  });
});
describe("booking and payment safety", () => {
  it("creates one pending request after agreement, never confirmed, payment goes to staff", async () => {
    const id = next(), t = await tenant(w, `book${id}`, { tg: id, mode: "auto" }), say = async (m: number, s: string) => { await tgPost(w, { business_message: tgMsg(`bc${id}`, 9004, m, s) }); await w.drain(); };
    await say(1, "កក់ឱ្យខ្ញុំមួយបន្ទប់"); await say(2, "Deluxe ថ្ងៃទី 5 មករា 2 យប់ 2 នាក់"); expect(w.sends().at(-1)!.body.text).toContain("$80"); expect((await w.api(t.user, "GET", `/w/${t.ws}/orders`)).json.orders).toHaveLength(0);
    await say(3, "យល់ព្រម"); await say(4, "យល់ព្រម");
    let { orders } = (await w.api(t.user, "GET", `/w/${t.ws}/orders`)).json; expect(orders).toHaveLength(1); expect(orders[0]).toMatchObject({ status: "requested", total_minor: 8000, party_size: 2, payment_status: "unverified" });
    await w.api(t.user, "POST", `/w/${t.ws}/conversations/${orders[0].conversation_id}/resume`); await say(5, "ខ្ញុំផ្ទេរលុយហើយ");
    ({ orders } = (await w.api(t.user, "GET", `/w/${t.ws}/orders`)).json); expect(orders[0]).toMatchObject({ status: "requested", payment_status: "review" });
    const [c] = await conversations(w, t); expect(c).toMatchObject({ needs_staff: true, staff_reason: "payment", handler: "human" });
    const act = (b: object) => w.api(t.user, "POST", `/w/${t.ws}/orders/${orders[0].id}/action`, b);
    expect((await act({ action: "confirm" })).json.error).toBe("availability_check_required"); expect((await act({ action: "confirm", availability_checked: true })).status).toBe(200); expect((await act({ action: "confirm", availability_checked: true })).status).toBe(409);
  });
});

describe("takeover", () => {
  it("during generation, the AI reply is discarded and its quota returned", async () => {
    const id = next(), t = await tenant(w, `take${id}`, { tg: id, mode: "auto" });
    let entered!: () => void, go!: () => void; const started = new Promise<void>((r) => (entered = r)), gate = new Promise<void>((r) => (go = r));
    w.setAi({ name: "slow", generate: async (a) => { entered(); await gate; return rulesProvider.generate(a); } });
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9005, 1, "មានចំណតឡានទេ?") }); const running = w.drain(); await started;
    const [c] = await conversations(w, t); expect((await w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/takeover`)).json.in_flight).toBe(0); go(); await running; expect(await w.sql`select id from messages where conversation_id = ${c.id} and sender = 'ai'`).toHaveLength(0);
    expect(w.sends()).toHaveLength(0); expect((await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.usage.live).toBe(0);
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9005, 2, "មាន wifi ទេ") }); await w.drain(); expect(w.sends()).toHaveLength(0);
  });
  it("cancels an AI reply waiting on provider throttling", async () => {
    const id = next(), t = await tenant(w, `thr${id}`, { tg: id, mode: "auto" });
    w.respond((c) => c.url.includes("/sendMessage") ? Response.json({ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { status: 429 }) : undefined);
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9006, 1, "មាន wifi ទេ") }); await w.drain(); expect(w.sends()).toHaveLength(1);
    const [c] = await conversations(w, t); await w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/takeover`); expect((await w.sql`select status from messages where conversation_id = ${c.id} and sender = 'ai'`)[0]!.status).toBe("cancelled"); w.respond(() => undefined); await w.sql`update job_outbox set run_after = now() where status = 'pending'`; await w.drain(); expect(w.sends()).toHaveLength(1);
  });
});

describe("send outcomes and policy", () => {
  const setup = async (mode = "manual") => { const id = next(), t = await tenant(w, `s${id}`, { page: `S${id}`, mode }); await metaPost(w, metaMsg(`S${id}`, "u", `m.${id}`, "hello")); await w.drain(); const [c] = await conversations(w, t); return { id, t, c, send: (key: string) => w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/messages`, { body: "ជំរាបសួរ", client_key: `key-${key}-0000` }) }; };
  it("a timeout becomes unknown, is never resent, and an echo resolves it", async () => {
    const { id, t, c, send } = await setup(); w.respond((x) => { if (x.url.includes("/messages?")) throw new Error("timeout"); return undefined; });
    expect((await send("a")).json.message.status).toBe("unknown"); await maintain(w.ctx); await w.drain(); expect(w.sends()).toHaveLength(1);
    await metaPost(w, { object: "page", entry: [{ id: `S${id}`, messaging: [{ sender: { id: `S${id}` }, recipient: { id: "u" }, timestamp: Date.now(), message: { mid: "echo.1", text: "ជំរាបសួរ", is_echo: true, app_id: META.app } }] }] }); await w.drain();
    const d = await detail(w, t, c.id); expect(d.messages).toHaveLength(2); expect(d.messages[1].status).toBe("accepted");
  });
  it("closed window, disabled outbound, revoked token", async () => {
    const { t, c, send } = await setup(); await w.sql`update conversations set last_inbound_at = now() - interval '25 hours' where id = ${c.id}`;
    expect((await send("b")).json.error).toBe("window_closed"); expect((await detail(w, t, c.id)).conversation.blocked).toBe("window_closed");
    await w.sql`update conversations set last_inbound_at = now() where id = ${c.id}`; w.env.OUTBOUND_MODE = "allowlist"; w.env.OUTBOUND_ALLOWLIST = "someone"; expect((await send("c")).json.error).toBe("outbound_disabled"); w.env.OUTBOUND_MODE = "live"; expect(w.sends()).toHaveLength(0);
    w.respond((x) => x.url.includes("/messages?") ? Response.json({ error: { code: 190, message: "expired" } }, { status: 400 }) : undefined); expect((await send("d")).json.message).toMatchObject({ status: "failed", error_code: "token_expired" });
    expect((await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections[0]).toMatchObject({ status: "error", last_error: "token_expired" }); expect((await send("e")).json.error).toBe("connection_inactive");
  });
  it("late webhooks cannot extend the window", async () => {
    const { id, t } = await setup(); const m = metaMsg(`S${id}`, "late", "late.1", "hi"); m.entry[0]!.messaging[0]!.timestamp = Date.now() - 30 * 3600_000; await metaPost(w, m); await w.drain();
    const c = (await conversations(w, t)).find((x) => Date.now() - Date.parse(x.last_inbound_at) > 864e5); expect((await detail(w, t, c.id)).conversation.blocked).toBe("window_closed");
  });
  it("a crashed worker leaves the send uncertain, not repeated", async () => {
    const { t, c } = await setup(); await w.sql`insert into messages(workspace_id, conversation_id, direction, sender, body, status, dispatched_at) values (${t.ws}, ${c.id}, 'out', 'staff', 'x', 'sending', now() - interval '5 minutes')`; await maintain(w.ctx); await w.drain();
    expect((await detail(w, t, c.id)).messages.at(-1)).toMatchObject({ status: "unknown", error_code: "worker_interrupted" }); expect(w.sends()).toHaveLength(0);
  });
});

describe("telegram business connection", () => {
  const link = async (t: { user: any; ws: string }, tgUser: number) => {
    const s = (await w.api(t.user, "POST", `/w/${t.ws}/connections/telegram/start`)).json; w.calls.length = 0;
    await tgPost(w, { message: { message_id: 1, from: { id: tgUser, first_name: "Owner" }, chat: { id: tgUser, type: "private" }, date: 1, text: `/start ${s.token}` } });
    const code = w.sends()[0]?.body.text.match(/\b\d{6}\b/)?.[0]; return { s, code, confirm: (c = code) => w.api(t.user, "POST", `/w/${t.ws}/connections/telegram/confirm`, { token: s.token, code: c }) };
  };
  const bc = (id: string, user: number, on = true) => ({ business_connection: { id, user: { id: user, first_name: "Owner" }, user_chat_id: user, date: 1, is_enabled: on, rights: { can_reply: true } } });
  it("binds only after the code is confirmed, revokes immediately, survives reconnect", async () => {
    const t = await tenant(w, "tgbind"); await tgPost(w, bc("bcX1", 61001)); expect((await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections).toHaveLength(0);
    const l = await link(t, 61001); expect((await l.confirm("000000")).json.error).toMatch(/wrong_code/); expect((await l.confirm()).json.state).toBe("bound"); expect((await l.confirm()).json.error).toBe("link_expired");
    let [c] = (await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections; expect(c).toMatchObject({ status: "active", automation_enabled: false });
    await tgPost(w, bc("bcX1", 61001, false)); [c] = (await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections; expect(c.status).toBe("revoked");
    await tgPost(w, bc("bcX2", 61001)); const after = (await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections; expect(after).toHaveLength(1); expect(after[0]).toMatchObject({ id: c.id, status: "active" });
    // another business cannot claim the same Telegram account
    const o = await tenant(w, "tgthief"), l2 = await link(o, 61001); expect((await l2.confirm()).json.error).toBe("telegram_already_claimed");
    // disconnect is local: webhook untouched, no deleteWebhook call
    w.calls.length = 0; expect((await w.api(t.user, "DELETE", `/w/${t.ws}/connections/${c.id}`)).json.ok).toBe(true); expect(w.calls).toHaveLength(0);
  });
  it("rechecks rights right before sending", async () => {
    const id = next(), t = await tenant(w, `rights${id}`, { tg: id, mode: "auto" });
    w.respond((c) => c.url.includes("getBusinessConnection") ? Response.json({ ok: true, result: { id: `bc${id}`, user: { id: Number(id) }, user_chat_id: 1, date: 1, is_enabled: true, rights: {} } }) : undefined);
    await tgPost(w, { business_message: tgMsg(`bc${id}`, 9010, 1, "មាន wifi ទេ") }); await w.drain(); expect(w.sends()).toHaveLength(0); const [c] = await conversations(w, t); expect((await detail(w, t, c.id)).messages.at(-1)).toMatchObject({ status: "failed", error_code: "no_reply_right" });
  });
});

describe("facebook connection", () => {
  it("binds state to browser and admin, is single-use, encrypts the token, blocks a second claim", async () => {
    const t = await tenant(w, "fbbind"), o = await tenant(w, "fbthief");
    w.respond((c) => { if (c.url.includes("oauth/access_token")) return Response.json({ access_token: "USER_TOKEN" }); if (c.url.includes("/me/accounts")) return Response.json({ data: [{ id: "PG1", name: "Icon", access_token: "PAGE_SECRET", tasks: ["MESSAGING", "MODERATE"] }, { id: "PG2", name: "NoMsg", access_token: "x", tasks: ["ANALYZE"] }] }); if (c.url.includes("/me?")) return Response.json({ id: "fb-1" }); return undefined; });
    const flow = async (x: typeof t) => { const r = await w.raw(`/api/w/${x.ws}/connections/meta/start`, { method: "POST", headers: { authorization: `Bearer ${x.user.token}` } }); const cookie = r.headers.get("set-cookie")!.split(";")[0]!, state = new URL(((await r.json()) as any).url).searchParams.get("state"); return { cookie, state }; };
    const cb = async (state: string | null, cookie: string) => (await w.raw(`/api/oauth/meta/callback?state=${state}&code=c`, { headers: { cookie } })).headers.get("location")!;
    const f = await flow(t); expect(await cb(f.state, "tob_oauth=other")).toContain("invalid_state"); const loc = await cb(f.state, f.cookie); expect(await cb(f.state, f.cookie)).toContain("invalid_state");
    const sel = new URL(loc).searchParams.get("meta_select"); expect((await w.api(o.user, "GET", `/w/${o.ws}/connections/meta/pages/${sel}`)).status).toBe(404);
    const pages = (await w.api(t.user, "GET", `/w/${t.ws}/connections/meta/pages/${sel}`)).json.pages; expect(pages).toEqual([{ id: "PG1", name: "Icon" }]);
    expect((await w.api(t.user, "POST", `/w/${t.ws}/connections/meta/select`, { selection: sel, page_id: "PG1" })).json.active).toBe(true);
    expect(JSON.stringify(await w.sql`select * from connection_credentials`)).not.toContain("PAGE_SECRET"); for (const c of w.calls) expect(c.url).not.toMatch(/PAGE_SECRET|USER_TOKEN|meta-test-secret/);
    const f2 = await flow(o), sel2 = new URL(await cb(f2.state, f2.cookie)).searchParams.get("meta_select"); expect((await w.api(o.user, "POST", `/w/${o.ws}/connections/meta/select`, { selection: sel2, page_id: "PG1" })).json.error).toBe("page_already_claimed");
    // Meta deauthorize callback
    const payload = Buffer.from(JSON.stringify({ user_id: "fb-1", algorithm: "HMAC-SHA256" })).toString("base64url"), sig = createHmac("sha256", META.secret).update(payload).digest("base64url");
    const post = (s: string) => w.raw("/webhooks/meta/data-deletion", { method: "POST", body: new URLSearchParams({ signed_request: s }) }); expect((await post(`bad.${payload}`)).status).toBe(403);
    const del = (await (await post(`${sig}.${payload}`)).json()) as any; expect((await w.api(null, "GET", `/public/deletion/${del.confirmation_code}`)).json.status).toBe("completed"); expect((await w.api(t.user, "GET", `/w/${t.ws}/connections`)).json.connections).toHaveLength(0);
  });
});
describe("dispatch is the last line of defence", () => {
  it.each(["revision", "human", "mode", "automation", "plan", "demo"])("a queued AI message is not sent when %s changed", async (what) => {
    const id = next(), t = await tenant(w, `last${id}`, { tg: id, mode: "auto" }); w.env.OUTBOUND_MODE = "off"; await tgPost(w, { business_message: tgMsg(`bc${id}`, 9020, 1, "hello") }); await w.drain(); w.env.OUTBOUND_MODE = "live"; w.calls.length = 0;
    const [c] = await w.sql`select id, revision from conversations where workspace_id = ${t.ws}`, [m] = await w.sql`insert into messages(workspace_id, conversation_id, direction, sender, body, status, ai_revision) values (${t.ws}, ${c!.id}, 'out', 'ai', 'x', 'queued', ${c!.revision}) returning id`;
    const q = { revision: w.sql`update conversations set revision = revision + 1 where id = ${c!.id}`, human: w.sql`update conversations set handler = 'human' where id = ${c!.id}`, mode: w.sql`update agent_settings set mode = 'copilot' where workspace_id = ${t.ws}`, automation: w.sql`update channel_connections set automation_enabled = false where id = ${t.tg}`, plan: w.sql`update subscriptions set period_end = now() where workspace_id = ${t.ws}`, demo: w.sql`update workspaces set is_demo = true where id = ${t.ws}` }; await q[what as keyof typeof q];
    await dispatch(w.ctx, m!.id); expect(w.sends()).toHaveLength(0); expect((await w.sql`select status from messages where id = ${m!.id}`)[0]!.status).toMatch(/cancelled|failed/);
  });
});
