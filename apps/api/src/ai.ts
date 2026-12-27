import { localDate, runEngine, type AgentSettings, type CatalogItem, type EngineInput, type EngineResult, type Faq, type PendingRequest, type Turn, type Usage } from "@tob/shared";
import type { Ctx } from "./env.ts";
import type { Db, Tx } from "./db.ts";

export async function loadKnowledge(db: Db, ws: string): Promise<Pick<EngineInput, "agent" | "faqs" | "catalog" | "businessName" | "today"> & { timezone: string; spendLimit: number }> {
  const [w] = await db<{ name: string; timezone: string; daily_ai_spend_limit_micros: number }[]>`select name, timezone, daily_ai_spend_limit_micros from workspaces where id = ${ws}`;
  const [agent] = await db<AgentSettings[]>`select * from agent_settings where workspace_id = ${ws}`;
  const faqs = await db<Faq[]>`select id, question, answer, keywords from faqs where workspace_id = ${ws} and approved order by created_at limit 500`;
  const catalog = await db<CatalogItem[]>`select id, kind, name, description, aliases, price_minor, currency, valid_from, valid_to, capacity from products where workspace_id = ${ws} and active and coalesce(stock, 1) > 0 order by created_at limit 500`;
  return { businessName: w!.name, agent: agent!, faqs, catalog, today: localDate(w!.timezone), timezone: w!.timezone, spendLimit: w!.daily_ai_spend_limit_micros };
}
export async function overSpend(db: Db, ws: string, limit: number): Promise<boolean> {
  const [r] = await db<{ c: number }[]>`select coalesce(sum(cost_micros), 0)::bigint c from ai_calls where workspace_id = ${ws} and created_at > now() - interval '24 hours'`;
  return r!.c >= limit;
}
export const logAi = (db: Db, ws: string, purpose: string, u: Usage, outcome: string) =>
  db`insert into ai_calls(workspace_id, purpose, model, input_tokens, output_tokens, cost_micros, latency_ms, outcome) values (${ws}, ${purpose}, ${u.model}, ${u.input_tokens}, ${u.output_tokens}, ${u.cost_micros}, ${u.latency_ms}, ${outcome})`;

/** Live, copilot and Playground all go through here: identical retrieval, guards and validation. */
export async function answer(ctx: Ctx, ws: string, purpose: "live" | "draft" | "playground", p: { message: string; history: Turn[]; pending: PendingRequest | null }): Promise<EngineResult> {
  const k = await loadKnowledge(ctx.sql, ws);
  const provider = (await overSpend(ctx.sql, ws, k.spendLimit)) ? null : ctx.ai;
  const r = await runEngine({ ...k, ...p }, provider);
  if (r.usage) await logAi(ctx.sql, ws, purpose, r.usage, r.action === "reply" ? r.source : `handoff:${r.reason}`);
  return r;
}
export async function history(db: Db, conversationId: string, limit = 12): Promise<Turn[]> {
  const rows = await db<{ sender: string; body: string }[]>`select sender, body from messages where conversation_id = ${conversationId} and deleted_at is null and body <> '' and status in ('received','accepted') order by seq desc limit ${limit}`;
  return rows.reverse().map((m) => ({ role: m.sender === "customer" ? "customer" : "agent", text: m.body.slice(0, 1000) }));
}
/** Creates one order request. The dedupe key makes a repeated agreement a no-op. */
export async function createRequest(tx: Tx, a: { ws: string; conversation_id: string; contact_id: string; request: PendingRequest; dedupe: string; is_test: boolean }): Promise<string | null> {
  const r = a.request;
  const [p] = await tx<{ id: string; name: string; price_minor: number; currency: string }[]>`select id, name, price_minor, currency from products where id = ${r.product_id ?? null} and workspace_id = ${a.ws}`;
  if (!p || r.total_minor == null) return null;
  const [c] = await tx<{ name: string; phone: string | null }[]>`select name, phone from contacts where id = ${a.contact_id}`;
  const [o] = await tx<{ id: string }[]>`insert into orders(workspace_id, contact_id, conversation_id, kind, check_in, check_out, party_size, contact_name, contact_phone, preferences, total_minor, currency, source, dedupe_key, is_test)
    values (${a.ws}, ${a.contact_id}, ${a.conversation_id}, ${r.kind}, ${r.check_in ?? null}, ${r.check_out ?? null}, ${r.party_size ?? null}, ${c?.name ?? null}, ${c?.phone ?? null}, ${r.preferences ?? null}, ${r.total_minor}, ${r.currency ?? p.currency}, 'ai', ${a.dedupe}, ${a.is_test})
    on conflict do nothing returning id`;
  if (!o) return null;
  await tx`insert into order_items(workspace_id, order_id, product_id, name, quantity, unit_price_minor) values (${a.ws}, ${o.id}, ${p.id}, ${p.name}, ${r.quantity ?? 1}, ${p.price_minor})`;
  await tx`insert into order_events(workspace_id, order_id, action, detail) values (${a.ws}, ${o.id}, 'requested', ${tx.json({ source: "ai" })})`;
  return o.id;
}
