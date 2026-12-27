import type { Db, Tx } from "./db.ts";
export type UsageKind = "live" | "draft" | "playground";
export type QuotaError = "plan_expired" | "quota_exceeded";
export interface Plan { plan_code: string; status: string; period_start: Date; period_end: Date; name: string; ai_replies: number; channel_rule: "one_total" | "per_provider"; channels_per_provider: number; seats: number; playground_per_day: number; drafts_per_day: number; price_usd_cents: number }
export const getPlan = async (db: Db, ws: string): Promise<Plan | undefined> =>
  (await db<Plan[]>`select s.plan_code, s.status, s.period_start, s.period_end, p.name, p.ai_replies, p.channel_rule, p.channels_per_provider, p.seats, p.playground_per_day, p.drafts_per_day, p.price_usd_cents from subscriptions s join plans p on p.code = s.plan_code where s.workspace_id = ${ws}`)[0];
export const planActive = (p: Plan | undefined): p is Plan => !!p && p.status !== "inactive" && p.period_end > new Date();
export async function usageCount(db: Db, ws: string, kind: UsageKind, since: Date): Promise<number> {
  const [r] = await db<{ n: number }[]>`select count(*)::int n from usage_reservations where workspace_id = ${ws} and kind = ${kind} and state <> 'released' and created_at >= ${since}`;
  return r!.n;
}
const dayAgo = () => new Date(Date.now() - 864e5);
/** Atomic: the subscription row lock serializes all reservations in a workspace. */
export async function reserve(tx: Tx, ws: string, kind: UsageKind, messageId: string | null): Promise<{ id: string } | { error: QuotaError }> {
  await tx`select 1 from subscriptions where workspace_id = ${ws} for update`;
  const plan = await getPlan(tx, ws);
  if (!planActive(plan)) return { error: "plan_expired" };
  const [limit, since] = kind === "live" ? [plan.ai_replies, plan.period_start] : [kind === "draft" ? plan.drafts_per_day : plan.playground_per_day, dayAgo()];
  if ((await usageCount(tx, ws, kind, since)) >= limit) return { error: "quota_exceeded" };
  const [r] = await tx<{ id: string }[]>`insert into usage_reservations(workspace_id, kind, message_id) values (${ws}, ${kind}, ${messageId}) returning id`;
  return r!;
}
export async function settle(db: Db, id: { id?: string; messageId?: string }): Promise<void> {
  await db`with s as (update usage_reservations set state = 'settled', resolved_at = now() where state = 'reserved' and (id = ${id.id ?? null} or message_id = ${id.messageId ?? null}) returning *)
    insert into usage_ledger(workspace_id, reservation_id, kind, units) select workspace_id, id, kind, 1 from s on conflict do nothing`;
}
export async function release(db: Db, id: { id?: string; messageId?: string }): Promise<void> {
  await db`update usage_reservations set state = 'released', resolved_at = now() where state = 'reserved' and (id = ${id.id ?? null} or message_id = ${id.messageId ?? null})`;
}
/** Channel slots by plan rule. Call inside a transaction that holds the subscription lock. */
export async function channelSlotError(tx: Tx, ws: string, provider: string, ignoreId?: string): Promise<string | null> {
  await tx`select 1 from subscriptions where workspace_id = ${ws} for update`;
  const plan = await getPlan(tx, ws); if (!planActive(plan)) return "plan_expired";
  const rows = await tx<{ provider: string }[]>`select provider from channel_connections where workspace_id = ${ws} and status <> 'disconnected' and id is distinct from ${ignoreId ?? null}`;
  const n = plan.channel_rule === "one_total" ? rows.length : rows.filter((r) => r.provider === provider).length;
  return n >= plan.channels_per_provider ? "channel_limit" : null;
}
