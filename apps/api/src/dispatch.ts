import type { Ctx } from "./env.ts";
import { log } from "./env.ts";
import { open } from "./crypto.ts";
import { metaSend } from "./channels/meta.ts";
import { getBusinessConnection, telegramSend } from "./channels/telegram.ts";
import { windowOpen, type SendResult } from "./channels/types.ts";
import { enqueue, type ConnRow, type ConvRow } from "./conversation.ts";
import { getPlan, planActive, release, settle } from "./quota.ts";

interface MsgRow { id: string; workspace_id: string; conversation_id: string; sender: string; body: string; status: string; ai_revision: number | null; is_handoff: boolean; is_test: boolean }
export const credentialAad = (connectionId: string) => `connection:${connectionId}`;
export function outboundAllowed(env: Ctx["env"], chatId: string): boolean {
  if (env.OUTBOUND_MODE === "live") return true;
  return env.OUTBOUND_MODE === "allowlist" && (env.OUTBOUND_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(chatId);
}
/** Why staff cannot send right now, or null. The UI shows the same reason. */
export function blockReason(env: Ctx["env"], conn: ConnRow, conv: Pick<ConvRow, "last_inbound_at" | "external_chat_id">, isDemo: boolean): string | null {
  if (isDemo) return "demo_workspace";
  if (conn.status === "disconnected") return "connection_disconnected";
  if (conn.status !== "active" || !conn.is_enabled) return "connection_inactive";
  if (conn.provider === "telegram" && !conn.rights?.can_reply) return "no_reply_right";
  if (!windowOpen(conv.last_inbound_at)) return "window_closed";
  if (!outboundAllowed(env, conv.external_chat_id)) return "outbound_disabled";
  return null;
}
export async function accessToken(ctx: Ctx, connectionId: string): Promise<string | null> {
  const [c] = await ctx.sql<{ ciphertext: string; iv: string; key_version: number }[]>`select ciphertext, iv, key_version from connection_credentials where connection_id = ${connectionId}`;
  return c ? open(ctx.env.CREDENTIAL_KEYS, c, credentialAad(connectionId)) : null;
}
/** Re-reads Telegram's current state right before a send, and stores what it says. */
export async function refreshTelegram(ctx: Ctx, conn: ConnRow): Promise<"ok" | "revoked" | "unverified"> {
  let r; try { r = await getBusinessConnection(ctx.env, ctx.fetch, conn.external_id); } catch { return "unverified"; }
  if ("error" in r) {
    if (r.error && r.error >= 400 && r.error < 500 && r.error !== 429) { await ctx.sql`update channel_connections set status = 'revoked', is_enabled = false, last_error = 'connection_revoked', updated_at = now() where id = ${conn.id} and status in ('active','error')`; return "revoked"; }
    return "unverified";
  }
  const b = r.connection, owned = String(b.user.id) === conn.external_owner_id;
  await ctx.sql`update channel_connections set is_enabled = ${b.is_enabled && owned}, rights = ${ctx.sql.json((b.rights ?? {}) as never)}, last_sync_at = now(), updated_at = now() where id = ${conn.id}`;
  return owned ? "ok" : "revoked";
}

/**
 * The only code path that sends to a customer. Moves queued → sending under the conversation lock,
 * then calls the provider exactly once. A message found in "sending" is never sent again.
 */
export async function dispatch(ctx: Ctx, messageId: string): Promise<string> {
  const { sql, env } = ctx;
  const [pre] = await sql<ConnRow[]>`select cc.* from messages m join conversations c on c.id = m.conversation_id join channel_connections cc on cc.id = c.connection_id where m.id = ${messageId} and m.status = 'queued'`;
  if (!pre) return "skipped";
  if (pre.provider === "telegram" && pre.status === "active" && env.OUTBOUND_MODE !== "off" && env.OUTBOUND_MODE && (await refreshTelegram(ctx, pre)) === "unverified") {
    return finish(ctx, messageId, { kind: "rejected", code: "rights_unverified", retryAfter: 15 }, "queued");
  }
  const prepared = await sql.begin(async (tx) => {
    const [conv] = await tx<ConvRow[]>`select * from conversations where id = (select conversation_id from messages where id = ${messageId}) for update`;
    const [m] = await tx<MsgRow[]>`select * from messages where id = ${messageId} for update`;
    if (!conv || !m || m.status !== "queued") return { skip: "skipped" };
    const [conn] = await tx<ConnRow[]>`select * from channel_connections where id = ${conv.connection_id}`;
    const [w] = await tx<{ is_demo: boolean }[]>`select is_demo from workspaces where id = ${conv.workspace_id}`;
    let why = blockReason(env, conn!, conv, w!.is_demo);
    let cancelled = false;
    if (m.sender === "ai" && !why) {
      const [a] = await tx<{ mode: string }[]>`select mode from agent_settings where workspace_id = ${conv.workspace_id}`;
      if (m.ai_revision !== conv.revision || (conv.handler !== "ai" && !m.is_handoff)) { why = "superseded"; cancelled = true; }
      else if (a?.mode !== "auto" || !conn!.automation_enabled) { why = "automation_off"; cancelled = true; }
      else if (!planActive(await getPlan(tx, conv.workspace_id))) why = "plan_expired";
    }
    if (why) {
      await tx`update messages set status = ${cancelled ? "cancelled" : "failed"}, error_code = ${why} where id = ${m.id}`;
      await release(tx, { messageId: m.id });
      return { skip: why };
    }
    await tx`update messages set status = 'sending', dispatched_at = now() where id = ${m.id}`;
    return { conn: conn!, conv, m };
  });
  if ("skip" in prepared) return prepared.skip!;
  const { conn, conv, m } = prepared;
  let result: SendResult;
  if (conn.provider === "telegram") result = await telegramSend(env, ctx.fetch, conn.external_id, conv.external_chat_id, m.body);
  else {
    let token: string | null = null; try { token = await accessToken(ctx, conn.id); } catch { /* unreadable key version */ }
    result = token ? await metaSend(env, ctx.fetch, conn.external_id, token, conv.external_chat_id, m.body) : { kind: "rejected", code: "credentials_unavailable", connection: "error" };
  }
  return finish(ctx, m.id, result, "sending");
}

async function finish(ctx: Ctx, id: string, r: SendResult, from: "queued" | "sending"): Promise<string> {
  return ctx.sql.begin(async (tx) => {
    // Same lock order as everywhere else: conversation first, then message.
    await tx`select 1 from conversations where id = (select conversation_id from messages where id = ${id}) for update`;
    const [m] = await tx<{ conversation_id: string; workspace_id: string; body: string; connection_id: string; status: string; attempts: number }[]>`
      select m.conversation_id, m.workspace_id, m.body, m.status, c.connection_id, (select count(*)::int from job_outbox j where j.kind = 'send' and j.conversation_id = m.conversation_id and j.payload->>'message_id' = m.id::text) attempts
      from messages m join conversations c on c.id = m.conversation_id where m.id = ${id} for update of m`;
    if (!m) return "skipped";
    if (r.kind === "accepted") {
      const [dup] = await tx`select id from messages where conversation_id = ${m.conversation_id} and provider_message_id = ${r.id} and id <> ${id}`;
      if (dup) await tx`delete from messages where id = ${dup.id} and sender = 'system'`; // echo arrived before this response
      await tx`update messages set status = 'accepted', provider_message_id = ${r.id}, accepted_at = coalesce(accepted_at, now()), error_code = null where id = ${id}`;
      await tx`update conversations set last_message_at = now(), last_message_preview = ${m.body.slice(0, 140)} where id = ${m.conversation_id}`;
      await tx`update channel_connections set last_sync_at = now(), last_error = null where id = ${m.connection_id}`;
      await settle(tx, { messageId: id });
      return "accepted";
    }
    if (m.status !== from) return m.status; // an echo already proved acceptance, or staff took over
    if (r.kind === "ambiguous") { // may or may not have been delivered: a person decides
      await tx`update messages set status = 'unknown', error_code = ${r.code} where id = ${id}`;
      log("warn", "send_unknown", { message_id: id, code: r.code });
      return "unknown";
    }
    if (r.retryAfter && m.attempts < 5) { // the provider definitely did not accept it, so retrying is safe
      await tx`update messages set status = 'queued', error_code = ${r.code} where id = ${id}`;
      await enqueue(tx, { kind: "send", workspace_id: m.workspace_id, conversation_id: m.conversation_id, ordering_key: `send:${m.conversation_id}`, payload: { message_id: id }, delay: Math.min(3600, r.retryAfter * 2 ** m.attempts) });
      return "queued";
    }
    await tx`update messages set status = 'failed', error_code = ${r.code} where id = ${id}`;
    await release(tx, { messageId: id });
    if (r.connection) await tx`update channel_connections set status = ${r.connection}, last_error = ${r.code}, updated_at = now() where id = ${m.connection_id} and status = 'active'`;
    log("warn", "send_failed", { message_id: id, code: r.code });
    return "failed";
  });
}
