import { ChannelEvent, withinHours, type PendingRequest } from "@tob/shared";
import type { Ctx } from "./env.ts";
import { log } from "./env.ts";
import { answer, createRequest, history, loadKnowledge } from "./ai.ts";
import { sha256 } from "./crypto.ts";
import { applyEvent, enqueue, invalidateAi, lockConversation, type ConnRow, type ConvRow } from "./conversation.ts";
import { dispatch } from "./dispatch.ts";
import { release, reserve, settle } from "./quota.ts";

interface Job { seq: number; kind: string; workspace_id: string; conversation_id: string | null; payload: Record<string, unknown>; attempts: number }
const MAX_ATTEMPTS = 6;

/** Runs due jobs until none are ready or the budget is spent. Safe to run concurrently. */
export async function drain(ctx: Ctx, max = 50, budgetMs = 25_000): Promise<number> {
  let n = 0; const end = Date.now() + budgetMs;
  while (n < max && Date.now() < end) {
    const [job] = await ctx.sql<Job[]>`select * from app.claim_job(interval '90 seconds')`;
    if (!job) break;
    n++;
    try { await run(ctx, job); await ctx.sql`update job_outbox set status = 'done', finished_at = now(), locked_until = null, last_error = null where seq = ${job.seq} and status = 'running'`; }
    catch (e) {
      const code = (e instanceof Error ? e.message : "error").slice(0, 80).replace(/[^\w .:-]/g, ""), dead = job.attempts >= MAX_ATTEMPTS;
      await ctx.sql`update job_outbox set status = ${dead ? "dead" : "pending"}, last_error = ${code}, locked_until = null, finished_at = ${dead ? new Date() : null}, run_after = now() + make_interval(secs => ${Math.min(900, 5 * 2 ** job.attempts)}) where seq = ${job.seq}`;
      log(dead ? "error" : "warn", dead ? "job_dead" : "job_retry", { seq: job.seq, kind: job.kind, attempts: job.attempts, code });
    }
  }
  return n;
}
async function run(ctx: Ctx, job: Job): Promise<void> {
  switch (job.kind) {
    case "channel_event": {
      const ev = ChannelEvent.parse(job.payload.event);
      await ctx.sql.begin(async (tx) => {
        const [conn] = await tx<ConnRow[]>`select * from channel_connections where id = ${String(job.payload.connection_id)} and status <> 'disconnected'`;
        if (conn) await applyEvent(tx, conn, ev);
      });
      return;
    }
    case "ai_reply": return aiReply(ctx, job);
    case "send": await dispatch(ctx, String(job.payload.message_id)); return;
    case "settle": return settle(ctx.sql, { messageId: String(job.payload.message_id) });
    default: throw new Error("unknown_job_kind");
  }
}

async function aiReply(ctx: Ctx, job: Job): Promise<void> {
  const { sql } = ctx, revision = Number(job.payload.revision), cid = job.conversation_id!, ws = job.workspace_id;
  const [conv] = await sql<ConvRow[]>`select * from conversations where id = ${cid}`;
  const [msg] = await sql<{ body: string; deleted_at: Date | null }[]>`select body, deleted_at from messages where id = ${String(job.payload.message_id)}`;
  if (!conv || !msg || msg.deleted_at || conv.revision !== revision || conv.handler !== "ai") return;
  const [conn] = await sql<ConnRow[]>`select * from channel_connections where id = ${conv.connection_id}`;
  const k = await loadKnowledge(sql, ws);
  if (k.agent.mode === "manual" || conn!.status !== "active" || !conn!.is_enabled) return flag(ctx, conv, null);
  const auto = k.agent.mode === "auto" && conn!.automation_enabled && withinHours(k.agent.hours, k.timezone);

  const clientKey = `ai:${revision}`;
  const [existing] = await sql<{ id: string; status: string }[]>`select id, status from messages where conversation_id = ${cid} and client_key = ${clientKey}`;
  if (existing) { if (existing.status === "queued") await dispatch(ctx, existing.id); return; } // resumed after a crash

  const id = crypto.randomUUID();
  const res = await sql.begin((tx) => reserve(tx, ws, auto ? "live" : "draft", id));
  if ("error" in res) return flag(ctx, conv, res.error);
  let sent = false;
  try {
    const turns = await history(sql, cid); if (turns.at(-1)?.role === "customer") turns.pop();
    const r = await answer(ctx, ws, auto ? "live" : "draft", { message: msg.body, history: turns, pending: conv.pending_request as PendingRequest | null });
    const ok = await sql.begin(async (tx) => {
      const c = await lockConversation(tx, ws, cid);
      if (!c || c.revision !== revision || c.handler !== "ai") return false; // taken over or superseded while generating
      if (r.createRequest) {
        const dedupe = await sha256(JSON.stringify([cid, r.createRequest.product_id, r.createRequest.check_in, r.createRequest.check_out, r.createRequest.quantity, r.createRequest.party_size, new Date().toISOString().slice(0, 10)]));
        await createRequest(tx, { ws, conversation_id: cid, contact_id: c.contact_id, request: r.createRequest, dedupe, is_test: c.is_test });
      }
      const staff = r.action === "handoff" || !!r.createRequest;
      if (staff) await tx`update conversations set needs_staff = true, staff_reason = ${r.reason ?? null} where id = ${cid}`;
      if (r.paymentReview) await tx`update orders set payment_status = 'review', updated_at = now() where conversation_id = ${cid} and status = 'requested' and payment_status = 'unverified'`;
      if (auto) {
        // Meta policy asks for disclosure when an automated conversation starts or follows a human one.
        const [prev] = await tx<{ sender: string }[]>`select sender from messages where conversation_id = ${cid} and direction = 'out' and status = 'accepted' order by seq desc limit 1`;
        const intro = prev?.sender === "ai" ? "" : /[\u1780-\u17ff]/.test(r.reply) ? `🤖 ${k.agent.agent_name} · ជំនួយការស្វ័យប្រវត្តិ\n` : `🤖 ${k.agent.agent_name} · automated assistant\n`;
        await tx`update conversations set pending_request = ${r.pending ? tx.json(r.pending as never) : null} ${r.action === "handoff" ? tx`, handler = 'human'` : tx``} where id = ${cid}`;
        await tx`insert into messages(id, workspace_id, conversation_id, direction, sender, body, status, client_key, ai_revision, is_handoff, is_test) values (${id}, ${ws}, ${cid}, 'out', 'ai', ${intro + r.reply}, 'queued', ${clientKey}, ${revision}, ${r.action === "handoff"}, ${c.is_test})`;
      } else {
        if (r.createRequest) await tx`update conversations set pending_request = null where id = ${cid}`;
        await tx`update ai_suggestions set status = 'stale' where conversation_id = ${cid} and status = 'ready'`;
        await tx`insert into ai_suggestions(workspace_id, conversation_id, body, facts, next_pending, reason, revision) values (${ws}, ${cid}, ${r.reply}, ${tx.json(r.facts.map((f) => ({ id: f.id, text: f.text })) as never)}, ${r.pending ? tx.json(r.pending as never) : null}, ${r.reason ?? null}, ${revision})`;
        await tx`update conversations set needs_staff = true, staff_reason = coalesce(${r.reason ?? null}, 'draft_ready') where id = ${cid}`;
        await settle(tx, { id: res.id });
      }
      return true;
    });
    if (!ok) return;
    sent = true;
    if (auto) await dispatch(ctx, id);
  } finally { if (!sent) await release(sql, { id: res.id }); }
}
const flag = (ctx: Ctx, c: ConvRow, reason: string | null) => ctx.sql`update conversations set needs_staff = true, staff_reason = ${reason ?? "manual"} where id = ${c.id} and revision = ${c.revision}`.then(() => undefined);

/** Cron: stale sends become "unknown", expired data is purged, queue health is reported. */
export async function maintain(ctx: Ctx): Promise<{ dead: number; oldest_seconds: number }> {
  const { sql } = ctx;
  await sql`update messages set status = 'unknown', error_code = 'worker_interrupted' where status = 'sending' and dispatched_at < now() - interval '2 minutes'`;
  // Queued messages whose sender died before dispatch: safe to try, dispatch() rechecks everything.
  const stuck = await sql<{ id: string; workspace_id: string; conversation_id: string }[]>`select id, workspace_id, conversation_id from messages m where status = 'queued' and created_at < now() - interval '1 minute' and not exists (select 1 from job_outbox j where j.kind = 'send' and j.conversation_id = m.conversation_id and j.payload->>'message_id' = m.id::text and j.status in ('pending','running')) limit 100`;
  for (const m of stuck) await enqueue(sql, { kind: "send", workspace_id: m.workspace_id, conversation_id: m.conversation_id, ordering_key: `send:${m.conversation_id}`, payload: { message_id: m.id } });
  await sql`update usage_reservations r set state = 'released', resolved_at = now() where state = 'reserved' and created_at < now() - interval '15 minutes' and not exists (select 1 from messages m where m.id = r.message_id)`;
  await sql`delete from messages m using workspaces w where w.id = m.workspace_id and m.created_at < now() - make_interval(days => w.retention_days)`;
  await sql`delete from webhook_receipts where received_at < now() - interval '14 days'`;
  await sql`update job_outbox set payload = '{}' where status in ('done','cancelled') and payload <> '{}' and finished_at < now() - interval '1 hour'`;
  await sql`delete from job_outbox where status in ('done','cancelled') and finished_at < now() - interval '7 days'`;
  await sql`delete from oauth_states where expires_at < now() - interval '1 day'`;
  await sql`delete from telegram_link_challenges where expires_at < now() - interval '1 day'`;
  await sql`delete from telegram_pending_connections where updated_at < now() - interval '30 days'`;
  await sql`delete from rate_limits where window_start < now() - interval '2 days'`;
  await sql`delete from workspaces where deletion_requested_at < now() - interval '7 days'`;
  const [h] = await sql<{ dead: number; oldest_seconds: number }[]>`select count(*) filter (where status = 'dead' and finished_at > now() - interval '1 hour')::int dead, coalesce(extract(epoch from now() - min(run_after) filter (where status = 'pending' and run_after <= now())), 0)::int oldest_seconds from job_outbox where status in ('dead','pending')`;
  if (h!.dead > 0 || h!.oldest_seconds > 300) {
    log("error", "queue_unhealthy", { ...h! });
    if (ctx.env.ALERT_WEBHOOK_URL) await ctx.fetch(ctx.env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `TOB AI ${ctx.env.APP_ENV}: dead=${h!.dead} oldest=${h!.oldest_seconds}s` }) }).catch(() => undefined);
  }
  return h!;
}
export { invalidateAi };
