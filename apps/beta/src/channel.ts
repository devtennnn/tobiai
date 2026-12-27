/** What Telegram and Messenger share: storing events in a workspace and sending exactly once. */
import { SandboxError, SendMessage, type ChannelEvent, type SandboxState } from "@tob/shared";
import { windowOpen, type SendResult } from "../../api/src/channels/types.ts";
import { load, save } from "./store.ts";

export const fail = (code: string, status = 409): never => { throw new SandboxError(code, status); }, now = () => new Date().toISOString(), log = (event: string, d: object = {}) => console.log(JSON.stringify({ event, ...d }));
/** The channel state a send is checked against. */
export interface Live { id: string; active: boolean; can_reply: boolean; send_ready?: boolean }
export function blockedBy(c: any, conn: Live | null): string | null {
  if (!c.real) return null;
  if (!conn || conn.id !== c.connection_id) return "connection_disconnected";
  if (!conn.active) return "connection_inactive";
  if (conn.send_ready === false) return "messenger_receive_only";
  if (!conn.can_reply) return "no_reply_right";
  if (!windowOpen(c.last_inbound_at ? new Date(c.last_inbound_at) : null)) return "window_closed";
  return c.send_allowed ? null : "test_account_required";
}
/** Load → change → save, retried when another request saved first. */
export async function mutate<T>(db: D1Database, ws: string, change: (s: SandboxState) => T, extra: () => D1PreparedStatement[] = () => []): Promise<T> {
  for (let i = 0; i < 6; i++) { const l = await load(db, ws); if (!l) return fail("not_found", 404); const r = change(l.state); if (await save(db, ws, l, extra())) return r; await new Promise((r) => setTimeout(r, 40 * (i + 1))); }
  return fail("conversation_changed");
}
/** Applies one provider event. Never triggers an AI answer. Returns false when the workspace is full. */
export function applyEvent(s: SandboxState, conn: { id: string; provider: "telegram" | "messenger" }, ev: ChannelEvent): boolean {
  let c = s.convs.find((x) => x.real && x.connection_id === conn.id && x.chat_id === ev.externalChatId);
  if (!c) {
    if (ev.type !== "message" && ev.type !== "outbound_echo") return true;
    if (s.convs.length >= 100) return false;
    const name = (ev.type === "message" && ev.senderName) || `${conn.provider === "telegram" ? "Telegram" : "Messenger"} ${ev.externalChatId.slice(-4)}`, ct = { id: crypto.randomUUID(), name, phone: null, email: null, preferences: null, tags: [], created_at: now() };
    s.contacts.unshift(ct); // people are never merged by name
    c = { id: crypto.randomUUID(), provider: conn.provider, real: true, connection_id: conn.id, chat_id: ev.externalChatId, send_allowed: false, handler: "human", status: "open", needs_staff: false, staff_reason: null, unread_count: 0, assigned_to: null, contact_name: name, contact_id: ct.id, last_inbound_at: null, last_message_at: now(), last_message_preview: "", messages: [], notes: [], suggestion: null, pending: null, next: null, ai_summary: null }; s.convs.push(c);
  }
  const find = (id: string) => c.messages.find((m: any) => m.tg_id === id), refresh = () => { const l = c.messages.filter((m: any) => !m.deleted_at).at(-1); c.last_message_preview = l ? (l.body || (l.transcript ? `🎤 ${l.transcript}` : l.attachments?.some((a: any) => a.type === "audio") ? "🎤" : "📎")).slice(0, 140) : ""; }; // tg_id: the provider's message id, on either channel
  if (ev.type === "message" || ev.type === "outbound_echo") {
    if (find(ev.messageId)) return true; const inbound = ev.type === "message";
    if (!inbound && ev.ownApp) { const mine = c.messages.find((m: any) => m.direction === "out" && !m.tg_id && ["sending", "unknown"].includes(m.status) && m.body === ev.text); if (mine) { mine.tg_id = ev.messageId; mine.status = "accepted"; mine.error_code = null; return true; } }
    if (s.convs.reduce((n, v) => n + v.messages.length, 0) >= 2000) return false;
    c.messages.push({ id: crypto.randomUUID(), seq: ++s.meta.seq, tg_id: ev.messageId, direction: inbound ? "in" : "out", sender: inbound ? "customer" : ev.ownApp ? "system" : "external_staff", body: ev.text, attachments: ev.attachments.map((a) => ({ type: a.type, ...(a.name ? { name: a.name } : {}), ...(a.type === "audio" && a.url ? { url: a.url } : {}) })), status: inbound ? "received" : "accepted", error_code: null, created_at: ev.at });
    c.messages.sort((a: any, b: any) => a.created_at.localeCompare(b.created_at) || a.seq - b.seq); c.last_message_at = now(); refresh(); c.suggestion = null;
    if (inbound) { if (!c.last_inbound_at || ev.at > c.last_inbound_at) c.last_inbound_at = ev.at; c.unread_count++; c.needs_staff = true; c.staff_reason = "manual"; } else { c.needs_staff = false; c.unread_count = 0; if (!ev.ownApp) c.handler = "human"; } // someone answered outside TOB AI: the AI steps aside until resumed
  } else if (ev.type === "edit") { const m = find(ev.messageId); if (m && !m.deleted_at && m.body !== ev.text) { m.body = ev.text; m.edited_at = ev.at; c.suggestion = null; refresh(); } }
  else if (ev.type === "delete") { for (const i of ev.messageIds) { const m = find(i); if (m) { m.body = ""; m.attachments = []; delete m.transcript; delete m.transcript_error; m.deleted_at = now(); } } c.suggestion = null; refresh(); }
  else for (const m of c.messages) { // delivery and read receipts
    if (m.direction !== "out" || m.status !== "accepted" || !((ev.type === "delivered" && ev.messageIds.includes(m.tg_id)) || (ev.watermark && m.created_at <= ev.watermark))) continue;
    m.delivered_at ??= ev.at; if (ev.type === "read") m.read_at ??= ev.at;
  }
  return true;
}
/** Saved as "sending" first, then sent exactly once. A lost answer becomes "unknown" and is never resent. */
export async function sendOnce(db: D1Database, ws: string, id: string, raw: unknown, conn: Live | null, transport: (chat: string, text: string) => Promise<SendResult>): Promise<{ message: any; result?: SendResult }> {
  const b = SendMessage.safeParse(raw); if (!b.success) return fail("validation", 422); const mid = crypto.randomUUID();
  const r = await mutate(db, ws, (s) => {
    const c = s.convs.find((x) => x.id === id) ?? fail("not_found", 404), dup = c.messages.find((x: any) => x.client_key === b.data.client_key); if (dup) return { dup, chat: "" };
    const why = blockedBy(c, conn); if (why) fail(why); if (s.convs.reduce((n, v) => n + v.messages.length, 0) >= 2000) fail("beta_limit");
    if (b.data.suggestion_id && c.suggestion?.id !== b.data.suggestion_id) return fail("conversation_changed", 409);
    const sug = b.data.suggestion_id && c.suggestion?.id === b.data.suggestion_id ? c.suggestion : null; c.pending = sug ? (c.next && sug.body.trim() === b.data.body ? c.next : c.next ? { ...c.next, stage: "collecting" } : null) : c.pending;
    c.messages.push({ id: mid, seq: ++s.meta.seq, direction: "out", sender: "staff", body: b.data.body, attachments: [], status: "sending", dispatched_at: now(), error_code: null, client_key: b.data.client_key, created_at: now() }); c.last_message_at = now(); c.last_message_preview = b.data.body.slice(0, 140); c.suggestion = null; c.needs_staff = false; c.staff_reason = null; c.unread_count = 0; return { dup: null, chat: c.chat_id as string };
  });
  if (r.dup) return { message: r.dup };
  const out = await transport(r.chat, b.data.body); if (out.kind !== "accepted") log("channel_send", { kind: out.kind, code: out.code });
  return { result: out, message: await mutate(db, ws, (s) => { const m = s.convs.find((x) => x.id === id)?.messages.find((x: any) => x.id === mid); if (m && m.status !== "accepted") { if (out.kind === "accepted") { m.tg_id = out.id; m.status = "accepted"; m.error_code = null; } else { m.status = out.kind === "ambiguous" ? "unknown" : "failed"; m.error_code = out.code; } } return m; }) };
}
