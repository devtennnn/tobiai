import type { ChannelEvent, Attachment } from "@tob/shared";
import type { Env } from "../env.ts";
import { hex, hmac, safeEqual, sha256, unb64 } from "../crypto.ts";
import type { SendResult } from "./types.ts";

export const META_SCOPES = ["pages_messaging", "pages_show_list", "pages_manage_metadata", "business_management"]; // business_management is a documented dependency
export const META_FIELDS = ["messages", "messaging_postbacks", "message_echoes", "message_deliveries", "message_reads", "message_edits"];
export const metaConfigured = (e: Env) => !!(e.META_APP_ID && e.META_APP_SECRET && e.META_VERIFY_TOKEN && e.META_GRAPH_VERSION);
const graph = (e: Env, path: string) => `https://graph.facebook.com/${e.META_GRAPH_VERSION}/${path}`;

export async function verifySignature(e: Pick<Env, "META_APP_SECRET">, raw: Uint8Array, header: string | undefined): Promise<boolean> {
  if (!header?.startsWith("sha256=") || !e.META_APP_SECRET) return false;
  return safeEqual(header.slice(7), hex(await hmac(e.META_APP_SECRET, raw)));
}
interface MetaMessage { mid?: string; text?: string; is_echo?: boolean; app_id?: number | string; attachments?: { type?: string; payload?: { title?: string; url?: string } }[]; num_edit?: number }
interface Messaging { sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number; message?: MetaMessage; message_edit?: { mid?: string; text?: string; num_edit?: number }; postback?: { mid?: string; title?: string; payload?: string }; delivery?: { mids?: string[]; watermark?: number }; read?: { watermark?: number } }
export interface MetaBody { object?: string; entry?: { id?: string; time?: number; messaging?: Messaging[] }[] }
export interface Routed { scopeId: string; dedupeKey: string; event: ChannelEvent }

const attach = (a: MetaMessage["attachments"]): Attachment[] => (a ?? []).slice(0, 20).map((x) => ({ type: (["image", "video", "audio", "file", "location"] as const).find((t) => t === x.type) ?? "other", ...(x.type === "audio" && typeof x.payload?.url === "string" && x.payload.url.length <= 3000 ? { url: x.payload.url } : {}) }));
/** Converts one webhook POST (possibly batched across Pages) to normalized events. */
export async function parseWebhook(e: Env, body: MetaBody): Promise<Routed[]> {
  const out: Routed[] = [];
  if (body.object !== "page") return out;
  for (const entry of body.entry ?? []) for (const m of entry.messaging ?? []) {
    const page = String(entry.id ?? ""), echo = !!m.message?.is_echo;
    const user = String((echo ? m.recipient?.id : m.sender?.id) ?? ""); if (!page || !user || user === page) continue;
    const at = new Date(m.timestamp ?? entry.time ?? Date.now()).toISOString(), base = { externalChatId: user, at };
    let event: ChannelEvent | null = null, key = "";
    if (m.message?.mid && !(m.message as { is_deleted?: boolean }).is_deleted) {
      const text = (m.message.text ?? "").slice(0, 8000), attachments = attach(m.message.attachments);
      event = echo ? { ...base, type: "outbound_echo", messageId: m.message.mid, text, attachments, ownApp: String(m.message.app_id ?? "") === e.META_APP_ID }
        : { ...base, type: "message", messageId: m.message.mid, senderId: user, text, attachments };
      key = `${event.type}:${m.message.mid}`;
    } else if (m.message?.mid) { event = { ...base, type: "delete", messageIds: [m.message.mid] }; key = `delete:${m.message.mid}`;
    } else if (m.message_edit?.mid) { event = { ...base, type: "edit", messageId: m.message_edit.mid, text: (m.message_edit.text ?? "").slice(0, 8000) }; key = `edit:${m.message_edit.mid}:${m.message_edit.num_edit ?? (await sha256(m.message_edit.text ?? ""))}`;
    } else if (m.postback) {
      const id = m.postback.mid ?? `pb:${await sha256(JSON.stringify([page, user, m.timestamp, m.postback.payload]))}`;
      event = { ...base, type: "message", messageId: id, senderId: user, text: (m.postback.title ?? "").slice(0, 8000), attachments: [] }; key = `message:${id}`;
    } else if (m.delivery) { event = { ...base, type: "delivered", messageIds: (m.delivery.mids ?? []).slice(0, 500), ...(m.delivery.watermark ? { watermark: new Date(m.delivery.watermark).toISOString() } : {}) }; key = `delivered:${await sha256(JSON.stringify([user, m.delivery]))}`;
    } else if (m.read?.watermark) { event = { ...base, type: "read", watermark: new Date(m.read.watermark).toISOString() }; key = `read:${user}:${m.read.watermark}`; }
    if (event) out.push({ scopeId: page, dedupeKey: key, event });
  }
  return out;
}

interface GraphError { error?: { code?: number; error_subcode?: number; message?: string } }
async function call<T>(e: Env, f: typeof fetch, method: string, path: string, token: string | null, body?: object | URLSearchParams): Promise<{ status: number; data: T & GraphError }> {
  const url = new URL(graph(e, path));
  if (token) url.searchParams.set("appsecret_proof", hex(await hmac(e.META_APP_SECRET!, token)));
  const res = await f(url.toString(), { method, signal: AbortSignal.timeout(15_000), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof URLSearchParams) ? { "content-type": "application/json" } : {}) }, ...(body ? { body: body instanceof URLSearchParams ? body : JSON.stringify(body) } : {}) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T & GraphError };
}
export async function metaSend(e: Env, f: typeof fetch, pageId: string, token: string, psid: string, text: string): Promise<SendResult> {
  let r; try { r = await call<{ message_id?: string }>(e, f, "POST", `${pageId}/messages`, token, { recipient: { id: psid }, messaging_type: "RESPONSE", message: { text } }); }
  catch { return { kind: "ambiguous", code: "network_or_timeout" }; }
  if (r.status < 300 && r.data.message_id) return { kind: "accepted", id: r.data.message_id };
  const err = r.data.error;
  if (!err || r.status >= 500 || err.code === 1 || err.code === 2) return { kind: "ambiguous", code: `meta_http_${r.status}` };
  if (err.code === 190) return { kind: "rejected", code: "token_expired", connection: "error" };
  if (err.error_subcode === 2018278) return { kind: "rejected", code: "window_closed" };
  if ([4, 17, 32, 613].includes(err.code ?? 0)) return { kind: "rejected", code: "rate_limited", retryAfter: 60 };
  if (err.code === 10 || err.code === 200) return { kind: "rejected", code: "permission_missing", connection: "error" };
  return { kind: "rejected", code: `meta_${err.code}${err.error_subcode ? `_${err.error_subcode}` : ""}` };
}
export function oauthUrl(e: Env, state: string): string {
  const u = new URL(`https://www.facebook.com/${e.META_GRAPH_VERSION}/dialog/oauth`);
  u.search = new URLSearchParams({ client_id: e.META_APP_ID!, redirect_uri: redirectUri(e), state, response_type: "code", ...(e.META_CONFIG_ID ? { config_id: e.META_CONFIG_ID } : { scope: META_SCOPES.join(",") }) }).toString();
  return u.toString();
}
const redirectUri = (e: Env) => `${e.APP_ORIGIN}/api/oauth/meta/callback`;
export interface EligiblePage { id: string; name: string; access_token: string; tasks?: string[] }
/** Secrets travel in POST bodies, never in URLs. */
export async function exchangeCode(e: Env, f: typeof fetch, code: string): Promise<{ userId: string; pages: EligiblePage[] }> {
  const creds = { client_id: e.META_APP_ID!, client_secret: e.META_APP_SECRET! };
  const a = await call<{ access_token?: string }>(e, f, "POST", "oauth/access_token", null, new URLSearchParams({ ...creds, redirect_uri: redirectUri(e), code }));
  if (!a.data.access_token) throw new Error("oauth_exchange_failed");
  const b = await call<{ access_token?: string }>(e, f, "POST", "oauth/access_token", null, new URLSearchParams({ ...creds, grant_type: "fb_exchange_token", fb_exchange_token: a.data.access_token }));
  const token = b.data.access_token ?? a.data.access_token;
  const me = await call<{ id?: string }>(e, f, "GET", "me?fields=id", token); if (!me.data.id) throw new Error("oauth_identity_failed");
  const pages = await call<{ data?: EligiblePage[] }>(e, f, "GET", "me/accounts?fields=id,name,access_token,tasks&limit=100", token);
  return { userId: me.data.id, pages: (pages.data.data ?? []).filter((p) => p.access_token && (!p.tasks || ["MESSAGING", "MODERATE"].every((t) => p.tasks!.includes(t)))) };
}
export async function subscribePage(e: Env, f: typeof fetch, pageId: string, token: string): Promise<boolean> {
  const r = await call<{ success?: boolean }>(e, f, "POST", `${pageId}/subscribed_apps`, token, { subscribed_fields: META_FIELDS }); return !!r.data.success;
}
export async function unsubscribePage(e: Env, f: typeof fetch, pageId: string, token: string): Promise<boolean> {
  const r = await call<{ success?: boolean }>(e, f, "DELETE", `${pageId}/subscribed_apps`, token); return !!r.data.success;
}
export async function pageStatus(e: Env, f: typeof fetch, pageId: string, token: string): Promise<{ ok: boolean; missing: string[]; code?: string }> {
  const r = await call<{ data?: { id: string; subscribed_fields?: string[] }[] }>(e, f, "GET", `${pageId}/subscribed_apps`, token);
  if (r.data.error) return { ok: false, missing: [], code: r.data.error.code === 190 ? "token_expired" : `meta_${r.data.error.code}` };
  const app = r.data.data?.find((a) => a.id === e.META_APP_ID), missing = META_FIELDS.filter((x) => !app?.subscribed_fields?.includes(x));
  return { ok: !!app && !missing.includes("messages"), missing };
}
/** Verifies the signed_request used by the deauthorize and data-deletion callbacks. */
export async function parseSignedRequest(e: Env, signed: string): Promise<{ user_id: string } | null> {
  const [sig, payload] = signed.split("."); if (!sig || !payload || !e.META_APP_SECRET) return null;
  try {
    if (!(await safeEqual(hex(unb64(sig).buffer as ArrayBuffer), hex(await hmac(e.META_APP_SECRET, payload))))) return null;
    const d = JSON.parse(new TextDecoder().decode(unb64(payload))) as { user_id?: string; algorithm?: string };
    return d.user_id && d.algorithm?.toUpperCase() === "HMAC-SHA256" ? { user_id: String(d.user_id) } : null;
  } catch { return null; }
}
