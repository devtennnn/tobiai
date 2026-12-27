import type { ChannelEvent } from "@tob/shared";
import type { Db, Tx } from "./db.ts";
import { release } from "./quota.ts";

export interface ConnRow { id: string; workspace_id: string; provider: "messenger" | "telegram"; app_id: string; external_id: string; external_owner_id: string | null; status: string; automation_enabled: boolean; is_enabled: boolean; rights: { can_reply?: boolean }; display_name: string; last_sync_at: Date | null }
export interface ConvRow { id: string; workspace_id: string; connection_id: string; contact_id: string; provider: "messenger" | "telegram"; external_chat_id: string; handler: "ai" | "human"; revision: number; last_inbound_at: Date | null; pending_request: unknown; is_test: boolean; needs_staff: boolean }
const DEBOUNCE_SECONDS = 3;

export const enqueue = (db: Db, j: { kind: string; workspace_id: string | null; conversation_id?: string | null; ordering_key: string; payload: object; delay?: number }) =>
  db`insert into job_outbox(kind, workspace_id, conversation_id, ordering_key, payload, run_after) values (${j.kind}, ${j.workspace_id}, ${j.conversation_id ?? null}, ${j.ordering_key}, ${db.json(j.payload as never)}, now() + make_interval(secs => ${j.delay ?? 0}))`;

/**
 * Invalidates everything the AI has in progress for a conversation. The caller must hold the row lock.
 * Any AI job or queued AI message that carries an older revision can no longer be sent.
 */
export async function invalidateAi(tx: Tx, conversationId: string): Promise<number> {
  const [c] = await tx<{ revision: number }[]>`update conversations set revision = revision + 1 where id = ${conversationId} returning revision`;
  await tx`update job_outbox set status = 'cancelled', finished_at = now() where conversation_id = ${conversationId} and kind = 'ai_reply' and status = 'pending'`;
  const msgs = await tx<{ id: string }[]>`update messages set status = 'cancelled', error_code = 'superseded' where conversation_id = ${conversationId} and sender = 'ai' and status = 'queued' returning id`;
  for (const m of msgs) await release(tx, { messageId: m.id });
  await tx`update ai_suggestions set status = 'stale' where conversation_id = ${conversationId} and status = 'ready'`;
  return c!.revision;
}
export const lockConversation = async (tx: Tx, ws: string, id: string): Promise<ConvRow | undefined> =>
  (await tx<ConvRow[]>`select * from conversations where id = ${id} and workspace_id = ${ws} for update`)[0];

const scheduleAi = (tx: Tx, c: { workspace_id: string; id: string }, messageId: string, revision: number) =>
  enqueue(tx, { kind: "ai_reply", workspace_id: c.workspace_id, conversation_id: c.id, ordering_key: `ai:${c.id}`, payload: { message_id: messageId, revision }, delay: DEBOUNCE_SECONDS });

const preview = (text: string, n: number) => (text || (n ? "📎" : "")).slice(0, 140);

/** Applies one normalized provider event. Idempotent: replays change nothing. */
export async function applyEvent(tx: Tx, conn: ConnRow, ev: ChannelEvent): Promise<void> {
  const ws = conn.workspace_id;
  await tx`select pg_advisory_xact_lock(hashtextextended(${`${conn.id}:${ev.externalChatId}`}, 0))`;
  let [conv] = await tx<ConvRow[]>`select * from conversations where connection_id = ${conn.id} and external_chat_id = ${ev.externalChatId} for update`;
  if (!conv) {
    if (ev.type !== "message" && ev.type !== "outbound_echo") return;
    const label = ev.type === "message" ? ev.senderName ?? null : null;
    let [ident] = await tx<{ contact_id: string }[]>`select contact_id from contact_identities where connection_id = ${conn.id} and external_user_id = ${ev.externalChatId}`;
    if (!ident) {
      // Every channel identity starts as its own contact. People are never merged by name.
      const [ct] = await tx<{ id: string }[]>`insert into contacts(workspace_id, name) values (${ws}, ${label ?? `${conn.provider === "messenger" ? "Messenger" : "Telegram"} ${ev.externalChatId.slice(-4)}`}) returning id`;
      await tx`insert into contact_identities(workspace_id, contact_id, connection_id, provider, external_user_id, display_name, username) values (${ws}, ${ct!.id}, ${conn.id}, ${conn.provider}, ${ev.externalChatId}, ${label}, ${ev.type === "message" ? ev.username ?? null : null})`;
      ident = { contact_id: ct!.id };
    }
    [conv] = await tx<ConvRow[]>`insert into conversations(workspace_id, connection_id, contact_id, provider, external_chat_id) values (${ws}, ${conn.id}, ${ident.contact_id}, ${conn.provider}, ${ev.externalChatId}) returning *`;
  }
  const c = conv!;
  switch (ev.type) {
    case "message": {
      const [m] = await tx<{ id: string }[]>`insert into messages(workspace_id, conversation_id, direction, sender, body, attachments, status, provider_message_id, provider_ts)
        values (${ws}, ${c.id}, 'in', 'customer', ${ev.text}, ${tx.json(ev.attachments as never)}, 'received', ${ev.messageId}, ${ev.at}) on conflict do nothing returning id`;
      if (!m) return;
      const revision = await invalidateAi(tx, c.id);
      // The provider's timestamp opens the reply window, so a delayed webhook cannot extend it.
      await tx`update conversations set last_message_at = now(), last_message_preview = ${preview(ev.text, ev.attachments.length)}, unread_count = unread_count + 1, status = 'open',
        last_inbound_at = greatest(coalesce(last_inbound_at, '-infinity'), least(${ev.at}::timestamptz, now())) where id = ${c.id}`;
      await tx`update channel_connections set last_inbound_at = now() where id = ${conn.id}`;
      // Retried webhooks can arrive out of order: always answer the newest message by provider time.
      const [newest] = await tx<{ id: string }[]>`select id from messages where conversation_id = ${c.id} and direction = 'in' and deleted_at is null order by provider_ts desc, seq desc limit 1`;
      if (c.handler === "ai" && !ev.automated) await scheduleAi(tx, c, newest!.id, revision); // never answer other bots: that could loop
      return;
    }
    case "outbound_echo": {
      if (ev.ownApp) {
        // Our own send. Use it as evidence for a message whose outcome was unknown.
        const [known] = await tx`select id from messages where conversation_id = ${c.id} and provider_message_id = ${ev.messageId}`;
        if (known) return;
        const [fixed] = await tx<{ id: string }[]>`update messages set status = 'accepted', provider_message_id = ${ev.messageId}, accepted_at = now(), error_code = null
          where id = (select id from messages where conversation_id = ${c.id} and direction = 'out' and provider_message_id is null and status in ('sending','unknown') and body = ${ev.text} order by seq limit 1) returning id`;
        if (fixed) { await tx`update usage_reservations set state = 'reserved' where message_id = ${fixed.id} and state = 'released'`; await enqueue(tx, { kind: "settle", workspace_id: ws, conversation_id: c.id, ordering_key: `settle:${fixed.id}`, payload: { message_id: fixed.id } }); return; }
      }
      const [m] = await tx`insert into messages(workspace_id, conversation_id, direction, sender, body, attachments, status, provider_message_id, provider_ts, accepted_at)
        values (${ws}, ${c.id}, 'out', ${ev.ownApp ? "system" : "external_staff"}, ${ev.text}, ${tx.json(ev.attachments as never)}, 'accepted', ${ev.messageId}, ${ev.at}, ${ev.at}) on conflict do nothing returning id`;
      if (!m) return;
      await tx`update conversations set last_message_at = now(), last_message_preview = ${preview(ev.text, ev.attachments.length)} where id = ${c.id}`;
      if (!ev.ownApp) { // a person answered in the native app: the AI steps aside until staff resume it
        await invalidateAi(tx, c.id);
        await tx`update conversations set handler = 'human', needs_staff = false, unread_count = 0 where id = ${c.id}`;
      }
      return;
    }
    case "edit": {
      const [m] = await tx<{ id: string; direction: string }[]>`update messages set body = ${ev.text}, edited_at = ${ev.at} where conversation_id = ${c.id} and provider_message_id = ${ev.messageId} and deleted_at is null and body is distinct from ${ev.text} returning id, direction`;
      if (!m || m.direction !== "in") return;
      const [later] = await tx`select 1 from messages where conversation_id = ${c.id} and seq > (select seq from messages where id = ${m.id}) and status <> 'cancelled' limit 1`;
      if (later) return; // already answered or superseded: never reply twice
      const revision = await invalidateAi(tx, c.id);
      await tx`update conversations set last_message_preview = ${preview(ev.text, 0)} where id = ${c.id}`;
      if (c.handler === "ai") await scheduleAi(tx, c, m.id, revision);
      return;
    }
    case "delete": {
      const gone = await tx<{ id: string; direction: string }[]>`update messages set body = '', attachments = '[]', deleted_at = now() where conversation_id = ${c.id} and provider_message_id in ${tx(ev.messageIds.length ? ev.messageIds : [""])} and deleted_at is null returning id, direction`;
      if (!gone.some((g) => g.direction === "in")) return;
      const revision = await invalidateAi(tx, c.id);
      const [last] = await tx<{ id: string; sender: string; body: string }[]>`select id, sender, body from messages where conversation_id = ${c.id} and deleted_at is null and status <> 'cancelled' order by seq desc limit 1`;
      await tx`update conversations set last_message_preview = ${last?.body.slice(0, 140) ?? ""} where id = ${c.id}`;
      if (last?.sender === "customer" && c.handler === "ai") await scheduleAi(tx, c, last.id, revision);
      return;
    }
    case "delivered":
      await tx`update messages set delivered_at = coalesce(delivered_at, ${ev.at}) where conversation_id = ${c.id} and direction = 'out' and status = 'accepted' and (provider_message_id in ${tx(ev.messageIds.length ? ev.messageIds : [""])} or accepted_at <= ${ev.watermark ?? null}::timestamptz)`;
      return;
    case "read":
      await tx`update messages set read_at = coalesce(read_at, ${ev.at}), delivered_at = coalesce(delivered_at, ${ev.at}) where conversation_id = ${c.id} and direction = 'out' and status = 'accepted' and accepted_at <= ${ev.watermark}::timestamptz`;
  }
}

/** Serialized with the final send decision through the conversation row lock. */
export async function takeOver(tx: Tx, ws: string, id: string, userId: string): Promise<{ in_flight: number } | null> {
  if (!(await lockConversation(tx, ws, id))) return null;
  await invalidateAi(tx, id);
  await tx`update conversations set handler = 'human', needs_staff = false, assigned_to = ${userId} where id = ${id}`;
  const [r] = await tx<{ n: number }[]>`select count(*)::int n from messages where conversation_id = ${id} and sender = 'ai' and status = 'sending'`;
  return { in_flight: r!.n };
}
export async function resumeAi(tx: Tx, ws: string, id: string): Promise<boolean> {
  if (!(await lockConversation(tx, ws, id))) return false;
  await invalidateAi(tx, id);
  await tx`update conversations set handler = 'ai', needs_staff = false, staff_reason = null where id = ${id}`;
  return true; // the AI waits for the next customer message; it does not answer old ones
}
