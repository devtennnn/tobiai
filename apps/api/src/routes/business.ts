import { Hono } from "hono";
import { AgentSettings, FaqInput, OrderAction, OrderInput, PlaygroundInput, ProductInput, nightsBetween, type PendingRequest } from "@tob/shared";
import { z } from "zod";
import { HttpError } from "../env.ts";
import { body, found, limit, member, need, readLimited, uuidParam, type AppEnv } from "../http.ts";
import { asUser, audit } from "../db.ts";
import { answer } from "../ai.ts";
import { hex, hmac, safeEqual } from "../crypto.ts";
import { release, reserve, settle } from "../quota.ts";

export const business = new Hono<AppEnv>();

business.get("/w/:ws/agent", member(), async (c) => c.json(found((await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select * from agent_settings where workspace_id = ${c.var.ws}`))[0])));
business.put("/w/:ws/agent", member("admin"), async (c) => {
  const b = await body(c, AgentSettings), { sql } = c.var.ctx;
  await sql.begin(async (tx) => {
    const [old] = await tx<{ mode: string }[]>`select mode from agent_settings where workspace_id = ${c.var.ws} for update`;
    await tx`update agent_settings set agent_name=${b.agent_name}, language=${b.language}, tone=${b.tone}, customer_term=${b.customer_term}, self_term=${b.self_term}, mode=${b.mode}, reply_length=${b.reply_length}, hours=${tx.json(b.hours as never)}, fallback=${b.fallback}, business_facts=${tx.json(b.business_facts as never)}, updated_at=now() where workspace_id=${c.var.ws}`;
    await audit(tx, c.var.ws, c.var.userId, "agent.updated", null, { mode_from: old?.mode ?? null, mode_to: b.mode });
  });
  return c.json({ ok: true });
});

business.get("/w/:ws/faqs", member(), async (c) => c.json({ faqs: await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select * from faqs where workspace_id = ${c.var.ws} order by created_at desc limit 500`) }));
business.post("/w/:ws/faqs", member("admin"), async (c) => {
  const b = await body(c, FaqInput); const [n] = await c.var.ctx.sql<{ n: number }[]>`select count(*)::int n from faqs where workspace_id = ${c.var.ws}`; if (n!.n >= 500) throw new HttpError(409, "faq_limit");
  return c.json((await c.var.ctx.sql`insert into faqs(workspace_id, question, answer, keywords, approved) values (${c.var.ws}, ${b.question}, ${b.answer}, ${b.keywords}, ${b.approved}) returning *`)[0], 201);
});
business.put("/w/:ws/faqs/:id", member("admin"), async (c) => { const b = await body(c, FaqInput); return c.json(found((await c.var.ctx.sql`update faqs set question=${b.question}, answer=${b.answer}, keywords=${b.keywords}, approved=${b.approved}, updated_at=now() where id=${uuidParam(c)} and workspace_id=${c.var.ws} returning *`)[0])); });
business.delete("/w/:ws/faqs/:id", member("admin"), async (c) => { found((await c.var.ctx.sql`delete from faqs where id=${uuidParam(c)} and workspace_id=${c.var.ws} returning id`)[0]); return c.json({ ok: true }); });

const photoUrl = async (c: { env: AppEnv["Bindings"] }, key: string | null) => {
  if (!key || !c.env.MEDIA_SIGNING_KEY) return null; const exp = Math.floor(Date.now() / 1000) + 600;
  return `/media/${key}?exp=${exp}&sig=${hex(await hmac(c.env.MEDIA_SIGNING_KEY, `${key}:${exp}`))}`;
};
business.get("/w/:ws/products", member(), async (c) => {
  const rows = await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx<{ photo_key: string | null }[]>`select * from products where workspace_id = ${c.var.ws} order by created_at desc limit 500`);
  return c.json({ products: await Promise.all(rows.map(async ({ photo_key, ...p }) => ({ ...p, photo_url: await photoUrl(c, photo_key) }))), photos_available: !!(c.env.MEDIA && c.env.MEDIA_SIGNING_KEY) });
});
business.post("/w/:ws/products", member("admin"), async (c) => {
  const b = await body(c, ProductInput); const [r] = await c.var.ctx.sql<{ id: string }[]>`insert into products(workspace_id, kind, name, description, aliases, price_minor, currency, valid_from, valid_to, capacity, stock, active) values (${c.var.ws}, ${b.kind}, ${b.name}, ${b.description}, ${b.aliases}, ${b.price_minor}, ${b.currency}, ${b.valid_from ?? null}, ${b.valid_to ?? null}, ${b.capacity ?? null}, ${b.stock ?? null}, ${b.active}) returning id`;
  await audit(c.var.ctx.sql, c.var.ws, c.var.userId, "product.created", r!.id, { price_minor: b.price_minor, currency: b.currency }); return c.json(r, 201);
});
business.put("/w/:ws/products/:id", member("admin"), async (c) => {
  const b = await body(c, ProductInput), id = uuidParam(c);
  found((await c.var.ctx.sql`update products set kind=${b.kind}, name=${b.name}, description=${b.description}, aliases=${b.aliases}, price_minor=${b.price_minor}, currency=${b.currency}, valid_from=${b.valid_from ?? null}, valid_to=${b.valid_to ?? null}, capacity=${b.capacity ?? null}, stock=${b.stock ?? null}, active=${b.active}, updated_at=now() where id=${id} and workspace_id=${c.var.ws} returning id`)[0]);
  await audit(c.var.ctx.sql, c.var.ws, c.var.userId, "product.updated", id, { price_minor: b.price_minor, currency: b.currency }); return c.json({ id });
});
business.delete("/w/:ws/products/:id", member("admin"), async (c) => {
  const id = uuidParam(c), r = found((await c.var.ctx.sql<{ photo_key: string | null }[]>`delete from products where id=${id} and workspace_id=${c.var.ws} returning photo_key`)[0]);
  if (r.photo_key) await c.env.MEDIA?.delete(r.photo_key); await audit(c.var.ctx.sql, c.var.ws, c.var.userId, "product.deleted", id); return c.json({ ok: true });
});
const sniff = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "image/png" : String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP" ? "image/webp" : null;
business.put("/w/:ws/products/:id/photo", member("admin"), async (c) => {
  if (!c.env.MEDIA || !c.env.MEDIA_SIGNING_KEY) throw new HttpError(503, "media_not_configured"); await limit(c, "upload", 30, 3600);
  const id = uuidParam(c), { sql } = c.var.ctx, cur = found((await sql<{ photo_key: string | null }[]>`select photo_key from products where id=${id} and workspace_id=${c.var.ws}`)[0]);
  const data = await readLimited(c.req.raw, 5_000_000), type = sniff(data); if (!type) throw new HttpError(415, "image_required");
  const key = `${c.var.ws}/${crypto.randomUUID()}`; await c.env.MEDIA.put(key, data, { httpMetadata: { contentType: type } });
  await sql`update products set photo_key=${key}, updated_at=now() where id=${id} and workspace_id=${c.var.ws}`; if (cur.photo_key) await c.env.MEDIA.delete(cur.photo_key);
  return c.json({ photo_url: await photoUrl(c, key) });
});
export const media = new Hono<AppEnv>();
media.get("/:ws/:file", async (c) => {
  const key = `${c.req.param("ws")}/${c.req.param("file")}`, exp = Number(c.req.query("exp"));
  if (!c.env.MEDIA || !c.env.MEDIA_SIGNING_KEY || !(exp > Date.now() / 1000) || !(await safeEqual(c.req.query("sig") ?? "", hex(await hmac(c.env.MEDIA_SIGNING_KEY, `${key}:${exp}`))))) return c.text("forbidden", 403);
  const o = await c.env.MEDIA.get(key); if (!o) return c.text("not found", 404);
  return new Response(o.body, { headers: { "content-type": o.httpMetadata?.contentType ?? "application/octet-stream", "cache-control": "private, max-age=600", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" } });
});

business.get("/w/:ws/orders", member(), async (c) => {
  const s = c.req.query("status"), off = Math.max(0, Math.min(100_000, Number(c.req.query("offset")) || 0));
  const rows = await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select o.*, (select coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity, 'unit_price_minor', i.unit_price_minor)), '[]') from order_items i where i.order_id = o.id) items,
    (select coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'at', e.created_at, 'actor_id', e.actor_id, 'detail', e.detail) order by e.created_at), '[]') from order_events e where e.order_id = o.id) events
    from orders o where o.workspace_id = ${c.var.ws} ${s && ["requested", "confirmed", "completed", "cancelled"].includes(s) ? tx`and o.status = ${s}` : tx``} order by o.created_at desc, o.id limit 51 offset ${off}`);
  return c.json({ orders: rows.slice(0, 50), next: rows.length > 50 ? off + 50 : null });
});
business.post("/w/:ws/orders", member(), async (c) => {
  const b = await body(c, OrderInput), ws = c.var.ws;
  const id = await c.var.ctx.sql.begin(async (tx) => {
    if (b.contact_id && !(await tx`select 1 from contacts where id=${b.contact_id} and workspace_id=${ws}`)[0]) throw new HttpError(422, "unknown_contact");
    if (b.conversation_id && !(await tx`select 1 from conversations where id=${b.conversation_id} and workspace_id=${ws}`)[0]) throw new HttpError(422, "unknown_conversation");
    const items = await tx<{ id: string; name: string; price_minor: number; currency: string }[]>`select id, name, price_minor, currency from products where workspace_id=${ws} and active and id in ${tx(b.items.map((i) => i.product_id))}`;
    if (items.length !== new Set(b.items.map((i) => i.product_id)).size) throw new HttpError(422, "unknown_product");
    if (new Set(items.map((i) => i.currency)).size > 1) throw new HttpError(422, "mixed_currency");
    const nights = b.kind === "booking" ? nightsBetween(b.check_in!, b.check_out!) : 1, price = (pid: string) => items.find((i) => i.id === pid)!;
    const total = b.items.reduce((s, i) => s + price(i.product_id).price_minor * i.quantity * nights, 0); // prices come from the catalog, never the client
    const [o] = await tx<{ id: string }[]>`insert into orders(workspace_id, contact_id, conversation_id, kind, check_in, check_out, party_size, contact_name, contact_phone, preferences, total_minor, currency, source, dedupe_key) values (${ws}, ${b.contact_id ?? null}, ${b.conversation_id ?? null}, ${b.kind}, ${b.kind === "booking" ? b.check_in! : null}, ${b.kind === "booking" ? b.check_out! : null}, ${b.party_size ?? null}, ${b.contact_name}, ${b.contact_phone}, ${b.preferences}, ${total}, ${items[0]!.currency}, 'staff', ${`staff:${b.client_key}`}) on conflict do nothing returning id`;
    if (!o) return (await tx<{ id: string }[]>`select id from orders where workspace_id=${ws} and dedupe_key=${`staff:${b.client_key}`}`)[0]!.id;
    for (const i of b.items) await tx`insert into order_items(workspace_id, order_id, product_id, name, quantity, unit_price_minor) values (${ws}, ${o.id}, ${i.product_id}, ${price(i.product_id).name}, ${i.quantity}, ${price(i.product_id).price_minor})`;
    await tx`insert into order_events(workspace_id, order_id, actor_id, action, detail) values (${ws}, ${o.id}, ${c.var.userId}, 'requested', ${tx.json({ source: "staff" })})`;
    return o.id;
  });
  return c.json({ id }, 201);
});
business.post("/w/:ws/orders/:id/action", member(), async (c) => {
  const b = await body(c, OrderAction), id = uuidParam(c), ws = c.var.ws, uid = c.var.userId;
  if (b.action === "payment_verified") need(c, "admin");
  await c.var.ctx.sql.begin(async (tx) => {
    const o = found((await tx<{ status: string; payment_status: string }[]>`select status, payment_status from orders where id=${id} and workspace_id=${ws} for update`)[0]);
    const from: Record<string, string[]> = { confirm: ["requested"], complete: ["confirmed"], cancel: ["requested", "confirmed"], payment_review: ["requested", "confirmed", "completed"], payment_verified: ["requested", "confirmed", "completed"] };
    if (!from[b.action]!.includes(o.status)) throw new HttpError(409, "invalid_transition");
    if (b.action === "confirm") { if (!b.availability_checked) throw new HttpError(422, "availability_check_required"); await tx`update orders set status='confirmed', availability_checked_by=${uid}, confirmed_by=${uid}, confirmed_at=now(), updated_at=now() where id=${id}`; }
    else if (b.action === "complete" || b.action === "cancel") await tx`update orders set status=${b.action === "cancel" ? "cancelled" : "completed"}, updated_at=now() where id=${id}`;
    else await tx`update orders set payment_status=${b.action === "payment_review" ? "review" : "verified"}, updated_at=now() where id=${id}`;
    await tx`insert into order_events(workspace_id, order_id, actor_id, action, detail) values (${ws}, ${id}, ${uid}, ${b.action}, ${tx.json({ from: o.status, payment_from: o.payment_status, note: b.note ?? null })})`;
    await audit(tx, ws, uid, `order.${b.action}`, id);
  });
  return c.json({ ok: true });
});

const Pending = z.object({ kind: z.enum(["order", "booking"]), stage: z.enum(["collecting", "awaiting_agreement"]), product_id: z.string().max(80).nullish(), quantity: z.number().int().min(1).max(1000).nullish(), check_in: z.iso.date().nullish(), check_out: z.iso.date().nullish(), party_size: z.number().int().min(1).max(500).nullish(), preferences: z.string().max(500).nullish(), total_minor: z.number().optional(), currency: z.enum(["USD", "KHR"]).optional() });
/** Same engine as live. Nothing here can create a message, an order or a provider call. */
business.post("/w/:ws/playground", member(), async (c) => {
  await limit(c, "playground", 20, 60); const b = await body(c, PlaygroundInput), { ctx, ws } = c.var, p = Pending.safeParse(b.pending);
  const res = await ctx.sql.begin((tx) => reserve(tx, ws, "playground", null)); if ("error" in res) throw new HttpError(409, res.error);
  try {
    const r = await answer(ctx, ws, "playground", { message: b.message, history: b.history, pending: p.success ? (p.data as PendingRequest) : null }); await settle(ctx.sql, { id: res.id });
    return c.json({ reply: r.reply, action: r.action, reason: r.reason ?? null, source: r.source, facts: r.facts.map((f) => ({ id: f.id, kind: f.kind, text: f.text })), pending: r.pending, would_create_request: !!r.createRequest, usage: r.usage, engine: ctx.ai?.name ?? "none" });
  } catch (e) { await release(ctx.sql, { id: res.id }); throw e; }
});

business.get("/w/:ws/analytics", member(), async (c) => {
  const days = c.req.query("days") === "30" ? 30 : 7, ws = c.var.ws;
  const r = await asUser(c.var.ctx.sql, c.var.userId, async (tx) => {
    const [w] = await tx<{ timezone: string }[]>`select timezone from workspaces where id = ${ws}`, tz = w!.timezone;
    // Whole local days, ending today.
    const since = tx`((date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${days - 1})) at time zone ${tz})`;
    const [m] = await tx`select count(*) filter (where direction='in')::int inbound, count(*) filter (where sender='ai' and status='accepted')::int ai_sent, count(*) filter (where sender in ('staff','external_staff') and status='accepted')::int staff_sent, count(*) filter (where status in ('failed','unknown'))::int problem_sends from messages where workspace_id=${ws} and not is_test and created_at >= ${since}`;
    const orders = await tx`select kind, count(*)::int n from orders where workspace_id=${ws} and not is_test and status in ('confirmed','completed') and confirmed_at >= ${since} group by kind`;
    const [o] = await tx`select count(*)::int pending from orders where workspace_id=${ws} and not is_test and status='requested'`;
    const [p] = await tx`select count(*) filter (where needs_staff)::int needs_staff, count(*) filter (where unread_count > 0)::int unread from conversations where workspace_id=${ws} and not is_test and status='open'`;
    // First inbound of each customer turn → first accepted reply after it.
    const [f] = await tx`with x as (select conversation_id, direction, coalesce(provider_ts, created_at) at_in, coalesce(accepted_at, created_at) at_out, seq, lag(direction) over (partition by conversation_id order by seq) prev from messages where workspace_id=${ws} and not is_test and status in ('received','accepted') and created_at >= ${since}),
      t as (select x.at_in, (select min(y.at_out) from x y where y.conversation_id=x.conversation_id and y.direction='out' and y.seq > x.seq) reply from x where direction='in' and prev is distinct from 'in')
      select count(*)::int turns, count(reply)::int answered, percentile_cont(0.5) within group (order by greatest(0, extract(epoch from reply - at_in)))::float median_seconds from t`;
    const series = await tx`select to_char(d, 'YYYY-MM-DD') as day, coalesce(sum(n) filter (where provider='messenger'),0)::int messenger, coalesce(sum(n) filter (where provider='telegram'),0)::int telegram
      from generate_series(date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${days - 1}), date_trunc('day', now() at time zone ${tz}), interval '1 day') d
      left join (select date_trunc('day', m.created_at at time zone ${tz}) dd, c.provider, count(*) n from messages m join conversations c on c.id=m.conversation_id where m.workspace_id=${ws} and m.direction='in' and not m.is_test and m.created_at >= ${since} group by 1,2) q on q.dd=d group by d order by d`;
    return { days, timezone: tz, messages: m, orders: Object.fromEntries(orders.map((x) => [x.kind, x.n])), pending: { ...o, ...p }, response: f, series };
  });
  return c.json(r);
});
