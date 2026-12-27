import type { Attachment, ChannelEvent } from "@tob/shared";
import type { Env } from "../env.ts";
import type { SendResult } from "./types.ts";

export const TELEGRAM_UPDATES = ["message", "business_connection", "business_message", "edited_business_message", "deleted_business_messages"];
export const telegramConfigured = (e: Env) => !!(e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_WEBHOOK_SECRET && e.TELEGRAM_BOT_USERNAME);
/** The numeric prefix of a bot token is the public bot id. */
export const botId = (e: Env) => e.TELEGRAM_BOT_TOKEN?.split(":")[0] ?? "";

interface TgUser { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }
export interface TgMessage { message_id: number; business_connection_id?: string; from?: TgUser; sender_business_bot?: TgUser; chat: { id: number; type: string; first_name?: string; last_name?: string; username?: string }; date: number; edit_date?: number; text?: string; caption?: string; photo?: { file_id: string; file_size?: number }[]; video?: TgFile; audio?: TgFile; voice?: TgFile; document?: TgFile; sticker?: TgFile; location?: object; contact?: object }
interface TgFile { file_id: string; file_name?: string; file_size?: number }
export interface TgRights { can_reply?: boolean; can_read_messages?: boolean; [k: string]: boolean | undefined }
export interface TgConnection { id: string; user: TgUser; user_chat_id: number; date: number; is_enabled: boolean; rights?: TgRights }
export interface TgUpdate { update_id: number; message?: TgMessage; business_connection?: TgConnection; business_message?: TgMessage; edited_business_message?: TgMessage; deleted_business_messages?: { business_connection_id: string; chat: { id: number }; message_ids: number[] } }

const name = (u: { first_name?: string; last_name?: string } | undefined) => [u?.first_name, u?.last_name].filter(Boolean).join(" ").slice(0, 200) || undefined;
function attachments(m: TgMessage): Attachment[] {
  const file = (type: Attachment["type"], f?: TgFile): Attachment[] => (f ? [{ type, provider_file_id: f.file_id, ...(f.file_name ? { name: f.file_name.slice(0, 200) } : {}), ...(f.file_size ? { size: f.file_size } : {}) }] : []);
  return [...file("image", m.photo?.at(-1)), ...file("video", m.video), ...file("audio", m.audio ?? m.voice), ...file("file", m.document), ...file("sticker", m.sticker), ...(m.location ? [{ type: "location" as const }] : []), ...(m.contact ? [{ type: "contact" as const }] : [])];
}
export const telegramDisplayName = (u: TgUser) => name(u) ?? u.username ?? "Telegram";
export function parseBusinessUpdate(u: TgUpdate): { connectionId: string; event: ChannelEvent } | null {
  const m = u.business_message ?? u.edited_business_message;
  if (m?.business_connection_id) {
    if (m.chat.type !== "private") return null;
    const base = { externalChatId: String(m.chat.id), messageId: String(m.message_id), at: new Date((m.edit_date ?? m.date) * 1000).toISOString(), text: (m.text ?? m.caption ?? "").slice(0, 8000) };
    if (u.edited_business_message) return { connectionId: m.business_connection_id, event: { ...base, type: "edit" } };
    // In a private business chat the customer is the chat; every other sender is the business side.
    if (m.from?.id === m.chat.id && !m.sender_business_bot) return { connectionId: m.business_connection_id, event: { ...base, type: "message", senderId: String(m.from.id), ...(name(m.from) ? { senderName: name(m.from) } : {}), ...(m.from.username ? { username: m.from.username } : {}), attachments: attachments(m), ...(m.from.is_bot ? { automated: true } : {}) } };
    return { connectionId: m.business_connection_id, event: { ...base, type: "outbound_echo", attachments: attachments(m), ownApp: !!m.sender_business_bot } };
  }
  const d = u.deleted_business_messages;
  return d ? { connectionId: d.business_connection_id, event: { type: "delete", externalChatId: String(d.chat.id), at: new Date().toISOString(), messageIds: d.message_ids.map(String).slice(0, 200) } } : null;
}
interface TgResponse<T> { ok: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }
export async function tg<T>(e: Env, f: typeof fetch, method: string, body: object = {}): Promise<{ status: number; data: TgResponse<T> }> {
  // The token is part of Telegram's URL by design: never log this URL or rethrow errors that contain it.
  let res: Response; try { res = await f(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new Error("telegram_network"); }
  return { status: res.status, data: (await res.json().catch(() => ({ ok: false }))) as TgResponse<T> };
}
export const getBusinessConnection = async (e: Env, f: typeof fetch, id: string) => { const r = await tg<TgConnection>(e, f, "getBusinessConnection", { business_connection_id: id }); return r.data.ok ? { connection: r.data.result! } : { error: r.data.error_code ?? r.status }; };
export async function telegramSend(e: Env, f: typeof fetch, connectionId: string, chatId: string, text: string): Promise<SendResult> {
  let r; try { r = await tg<{ message_id: number }>(e, f, "sendMessage", { business_connection_id: connectionId, chat_id: Number(chatId), text }); }
  catch { return { kind: "ambiguous", code: "network_or_timeout" }; }
  const d = r.data;
  if (d.ok && d.result) return { kind: "accepted", id: String(d.result.message_id) };
  if (d.error_code === 429) return { kind: "rejected", code: "rate_limited", retryAfter: d.parameters?.retry_after ?? 30 };
  if (!d.error_code || d.error_code >= 500) return { kind: "ambiguous", code: `telegram_http_${r.status}` };
  const text_ = d.description ?? "";
  if (/BUSINESS_CONNECTION_INVALID|business connection not found/i.test(text_)) return { kind: "rejected", code: "connection_revoked", connection: "revoked" };
  if (/BUSINESS_PEER|USAGE_MISSING|PEER_ID_INVALID/i.test(text_)) return { kind: "rejected", code: "chat_not_eligible" };
  return { kind: "rejected", code: `telegram_${d.error_code}` };
}
