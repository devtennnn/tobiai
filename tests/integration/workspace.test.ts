import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reserve } from "../../apps/api/src/quota.ts";
import { conversations, metaMsg, metaPost, tenant, world, type World } from "../support/harness.ts";
let w: World; beforeAll(async () => { w = await world("tob_test_workspace"); }); afterAll(() => w.close());

it("concurrent quota reservations never exceed the limit", async () => {
  const t = await tenant(w, "quota", { plan: "trial" }); await w.sql`insert into usage_reservations(workspace_id, kind, state) select ${t.ws}, 'live', 'settled' from generate_series(1, 95)`;
  const r = await Promise.all(Array.from({ length: 20 }, () => w.sql.begin((tx) => reserve(tx, t.ws, "live", null)))); expect(r.filter((x) => "id" in x)).toHaveLength(5);
});
it("exhausted quota and expired trial stop the AI but not staff", async () => {
  const t = await tenant(w, "expired", { plan: "trial", page: "EX1", mode: "auto" }); await w.sql`update subscriptions set period_end = now() - interval '1 hour' where workspace_id = ${t.ws}`;
  await metaPost(w, metaMsg("EX1", "u", "ex.1", "មាន wifi ទេ")); await w.drain(); expect(w.sends()).toHaveLength(0); const [c] = await conversations(w, t); expect(c.staff_reason).toBe("plan_expired");
  expect((await w.api(t.user, "POST", `/w/${t.ws}/conversations/${c.id}/messages`, { body: "ok", client_key: "manual-01" })).json.message.status).toBe("accepted");
});
it("one trial per owner", async () => {
  const u = await w.user("multi"), a = (await w.api(u, "POST", "/workspaces", { name: "one", business_type: "other" })).json.id, b = (await w.api(u, "POST", "/workspaces", { name: "two", business_type: "other" })).json.id;
  expect((await w.api(u, "GET", `/w/${a}/billing`)).json).toMatchObject({ active: true, usage: { live_limit: 100 } }); expect((await w.api(u, "GET", `/w/${b}/billing`)).json.active).toBe(false);
});
it("playground uses its own quota and creates nothing outbound", async () => {
  const t = await tenant(w, "play"), before = w.calls.length; const r = await w.api(t.user, "POST", `/w/${t.ws}/playground`, { message: "បងមួយយប់ម៉ាន?" });
  expect(r.json.reply).toContain("$25"); expect(r.json.facts).toHaveLength(3); expect(w.calls.length).toBe(before);
  expect((await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.usage).toMatchObject({ live: 0, playground_today: 1 }); const [m] = await w.sql`select count(*)::int n from messages where workspace_id = ${t.ws}`; expect(m!.n).toBe(0);
});
describe("roles, invitations, billing", () => {
  it("staff limits, email-bound invitations, seats", async () => {
    const t = await tenant(w, "team"), s = await w.user("teamstaff"), x = await w.user("outsider"); const inv = (await w.api(t.user, "POST", `/w/${t.ws}/invitations`, { email: s.email, role: "staff" })).json, token = inv.url.split("/").pop();
    expect((await w.api(x, "POST", "/invitations/accept", { token })).status).toBe(403); expect((await w.api(s, "POST", "/invitations/accept", { token })).status).toBe(200); expect((await w.api(s, "POST", "/invitations/accept", { token })).status).toBe(404);
    for (const [m, p, b] of [["POST", "/faqs", { question: "q", answer: "a" }], ["PATCH", "", { name: "x" }], ["POST", "/connections/telegram/start", undefined], ["GET", "/audit", undefined], ["POST", "/invoices", { plan_code: "sales_team" }]] as const) expect((await w.api(s, m, `/w/${t.ws}${p}`, b)).status, p).toBe(403);
    await w.api(t.user, "POST", `/w/${t.ws}/invitations`, { email: "third@example.test", role: "staff" }); expect((await w.api(t.user, "POST", `/w/${t.ws}/invitations`, { email: "fourth@example.test", role: "staff" })).json.error).toBe("seat_limit");
    await w.api(t.user, "DELETE", `/w/${t.ws}/members/${s.id}`); expect((await w.api(s, "GET", `/w/${t.ws}`)).status).toBe(404); // same token, access gone
  });
  it("no self-granted plans; approval is verified, unique and idempotent", async () => {
    const t = await tenant(w, "bill", { plan: "trial" }), o = await tenant(w, "bill2", { plan: "trial" }), admin = await w.user("platform"); w.env.PLATFORM_ADMIN_USER_IDS = admin.id;
    expect((await w.api(t.user, "POST", `/w/${t.ws}/invoices`, { plan_code: "sales_team" })).json.error).toBe("billing_pending"); expect((await w.api(t.user, "GET", "/platform/overview")).status).toBe(404);
    await w.api(admin, "PUT", "/platform/settings/khqr_merchant", { merchant_name: "TEST", qr_payload: "TEST-ONLY" });
    const i = (await w.api(t.user, "POST", `/w/${t.ws}/invoices`, { plan_code: "sales_team" })).json, j = (await w.api(o.user, "POST", `/w/${o.ws}/invoices`, { plan_code: "sales_team" })).json;
    await w.api(t.user, "POST", `/w/${t.ws}/invoices/${i.id}/submit`); expect((await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.plan.plan_code).toBe("trial");
    expect((await w.api(t.user, "POST", `/platform/invoices/${i.id}/review`, { approve: true, bank_reference: "B1" })).status).toBe(404); const ok = (x: string) => w.api(admin, "POST", `/platform/invoices/${x}/review`, { approve: true, bank_reference: "B1" });
    await ok(i.id); const end = (await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.plan.period_end; expect((await ok(i.id)).json.already).toBe(true); expect((await w.api(t.user, "GET", `/w/${t.ws}/billing`)).json.plan).toMatchObject({ plan_code: "sales_team", period_end: end });
    expect((await ok(j.id)).json.error).toBe("bank_reference_used");
  });
});
it("orders are priced by the server and staff retries do not duplicate", async () => {
  const t = await tenant(w, "orders"), [p] = await w.sql`select id from products where workspace_id = ${t.ws} and name = 'Deluxe'`; const b = { kind: "booking", check_in: "2027-01-05", check_out: "2027-01-08", items: [{ product_id: p!.id, quantity: 2 }], client_key: "same-key-1", total_minor: 1 };
  const [x, y] = await Promise.all([w.api(t.user, "POST", `/w/${t.ws}/orders`, b), w.api(t.user, "POST", `/w/${t.ws}/orders`, b)]); expect(x.json.id).toBe(y.json.id); const { orders } = (await w.api(t.user, "GET", `/w/${t.ws}/orders`)).json; expect(orders).toHaveLength(1); expect(orders[0].total_minor).toBe(24000);
});
it("analytics count real accepted traffic only", async () => {
  const t = await tenant(w, "stats", { page: "ST1", mode: "auto" }); await metaPost(w, metaMsg("ST1", "u", "st.1", "មាន wifi ទេ")); await w.drain(); await w.sql`insert into messages(workspace_id, conversation_id, direction, sender, status, is_test) select workspace_id, id, 'in', 'customer', 'received', true from conversations where workspace_id = ${t.ws}`;
  const a = (await w.api(t.user, "GET", `/w/${t.ws}/analytics`)).json; expect(a.messages).toMatchObject({ inbound: 1, ai_sent: 1 }); expect(a.series).toHaveLength(7); expect(a.series.at(-1).messenger).toBe(1); expect(a.response).toMatchObject({ turns: 1, answered: 1 });
});
it("rejects bad origins, content types and tokens", async () => {
  const t = await tenant(w, "csrf"); const h = { authorization: `Bearer ${t.user.token}`, "content-type": "application/json" }; expect((await w.raw("/api/me", { method: "PATCH", headers: { ...h, origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
  expect((await w.raw("/api/me", { method: "PATCH", headers: { ...h, "content-type": "text/plain" }, body: "{}" })).status).toBe(415); expect((await w.api({ ...t.user, token: "a.b.c" }, "GET", "/me")).status).toBe(401);
});
it("conversation pagination is complete and has no duplicates; search is tenant scoped", async () => {
  const t = await tenant(w, "pages", { page: "PG9", mode: "manual" }); for (let i = 0; i < 35; i++) await metaPost(w, metaMsg("PG9", `c${i}`, `pg.${i}`, `hello ${i}`)); await w.drain();
  const a = (await w.api(t.user, "GET", `/w/${t.ws}/conversations`)).json, b = (await w.api(t.user, "GET", `/w/${t.ws}/conversations?cursor=${encodeURIComponent(a.next)}`)).json; expect(new Set([...a.conversations, ...b.conversations].map((c: any) => c.id)).size).toBe(35); expect(b.next).toBeNull();
  expect((await w.api(t.user, "GET", `/w/${t.ws}/conversations?q=${encodeURIComponent("hello 34")}`)).json.conversations).toHaveLength(1);
});
