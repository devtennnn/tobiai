import { afterAll, beforeAll, expect, it } from "vitest";
import { asUser } from "../../apps/api/src/db.ts";
import { metaMsg, metaPost, tenant, world, type World } from "../support/harness.ts";
let w: World, a: Awaited<ReturnType<typeof tenant>>, b: typeof a;
beforeAll(async () => {
  w = await world("tob_test_rls"); a = await tenant(w, "alpha", { page: "p1", tg: "501" }); b = await tenant(w, "beta", { page: "p2", tg: "502" });
  await metaPost(w, metaMsg("p1", "u1", "m1", "កក់ Deluxe 5/1 2 យប់ 2 នាក់")); await metaPost(w, metaMsg("p2", "u2", "m2", "hello")); await w.drain();
});
afterAll(() => w.close());
const PRIVATE = ["connection_credentials", "oauth_states", "telegram_link_challenges", "telegram_links", "telegram_pending_connections", "webhook_receipts", "job_outbox", "rate_limits", "trial_claims", "deletion_requests"];

it("every public table has RLS enabled", async () => {
  expect(await w.sql`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and relkind = 'r' and not relrowsecurity`).toHaveLength(0);
});
it("no tenant table leaks a row to another business", async () => {
  const tables = await w.sql<{ table_name: string }[]>`select distinct c.table_name from information_schema.columns c join information_schema.table_privileges p on p.table_name = c.table_name and p.grantee = 'authenticated' and p.privilege_type = 'SELECT' where c.table_schema = 'public' and c.column_name = 'workspace_id'`;
  expect(tables.length).toBeGreaterThan(15);
  for (const { table_name: t } of tables) {
    const [own, other] = await asUser(w.sql, a.user.id, async (tx) => [await tx`select count(*)::int n from ${tx(t)} where workspace_id = ${a.ws}`, await tx`select count(*)::int n from ${tx(t)} where workspace_id <> ${a.ws}`]);
    expect(other![0]!.n, t).toBe(0); if (["messages", "faqs", "products", "conversations", "contacts"].includes(t)) expect(own![0]!.n, t).toBeGreaterThan(0);
  }
  expect(await asUser(w.sql, a.user.id, (tx) => tx`select id from workspaces`)).toHaveLength(1);
});
it("browser roles cannot read secrets or write anything", async () => {
  for (const t of PRIVATE) await expect(asUser(w.sql, a.user.id, (tx) => tx`select * from ${tx(t)}`), t).rejects.toMatchObject({ code: "42501" });
  await expect(asUser(w.sql, a.user.id, (tx) => tx`select token_hash from invitations`)).rejects.toMatchObject({ code: "42501" });
  const writable = await w.sql`select table_name, privilege_type from information_schema.table_privileges where grantee in ('anon','authenticated') and table_schema = 'public' and privilege_type <> 'SELECT'`;
  expect(writable).toHaveLength(0);
  await expect(asUser(w.sql, a.user.id, (tx) => tx`update subscriptions set plan_code = 'sales_team'`)).rejects.toMatchObject({ code: "42501" });
  await expect(asUser(w.sql, a.user.id, (tx) => tx`select * from app.claim_job(interval '1 second')`)).rejects.toBeTruthy();
});
it("anonymous role only sees public plans and settings", async () => {
  await w.sql.begin(async (tx) => { await tx`set local role anon`; expect((await tx`select * from plans`).length).toBe(4); });
  await expect(w.sql.begin(async (tx) => { await tx`set local role anon`; await tx`select * from messages`; })).rejects.toMatchObject({ code: "42501" });
});
it("realtime topics are limited to members and carry only ids", async () => {
  const read = (user: string, topic: string) => w.sql.begin(async (tx) => { await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user })}, true), set_config('realtime.topic', ${topic}, true)`; await tx`set local role authenticated`; return tx`select payload from realtime.messages where topic = ${topic}`; });
  const own = await read(a.user.id, `ws:${a.ws}`); expect(own.length).toBeGreaterThan(0);
  expect(await read(b.user.id, `ws:${a.ws}`)).toHaveLength(0);
  for (const r of own) expect(Object.keys(r.payload).sort()).toEqual(["conversation_id", "table"]);
});
it("composite keys stop cross-tenant references even for the server role", async () => {
  const [c] = await w.sql`select id from conversations where workspace_id = ${b.ws}`;
  await expect(w.sql`insert into conversation_notes(workspace_id, conversation_id, author_id, body) values (${a.ws}, ${c!.id}, ${a.user.id}, 'x')`).rejects.toMatchObject({ code: "23503" });
});
it("API denies cross-tenant access on every workspace route", async () => {
  const [c] = await w.sql`select id from conversations where workspace_id = ${b.ws}`, [p] = await w.sql`select id from products where workspace_id = ${b.ws} limit 1`, [f] = await w.sql`select id from faqs where workspace_id = ${b.ws} limit 1`, [ct] = await w.sql`select id from contacts where workspace_id = ${b.ws}`;
  for (const path of ["", "/conversations", "/contacts", "/products", "/orders", "/agent", "/faqs", "/connections", "/members", "/billing", "/analytics", "/audit"]) expect((await w.api(a.user, "GET", `/w/${b.ws}${path}`)).status, path).toBe(404);
  // Own workspace in the path, someone else's object id.
  expect((await w.api(a.user, "GET", `/w/${a.ws}/conversations/${c!.id}`)).status).toBe(404);
  expect((await w.api(a.user, "POST", `/w/${a.ws}/conversations/${c!.id}/takeover`)).status).toBe(404);
  expect((await w.api(a.user, "POST", `/w/${a.ws}/conversations/${c!.id}/messages`, { body: "x", client_key: "12345678" })).status).toBe(404);
  expect((await w.api(a.user, "DELETE", `/w/${a.ws}/faqs/${f!.id}`)).status).toBe(404);
  expect((await w.api(a.user, "DELETE", `/w/${a.ws}/contacts/${ct!.id}`)).status).toBe(404);
  expect((await w.api(a.user, "DELETE", `/w/${a.ws}/connections/${b.tg}`)).status).toBe(404);
  expect((await w.api(a.user, "POST", `/w/${a.ws}/orders`, { kind: "order", items: [{ product_id: p!.id, quantity: 1 }], client_key: "12345678" })).status).toBe(422);
  expect((await w.api(null, "GET", `/w/${a.ws}`)).status).toBe(401);
});
