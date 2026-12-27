import { z } from "zod";
import { localDate, runEngine, type AiProvider, type CatalogItem, type EngineResult, type Faq, type PendingRequest, type Turn } from "./engine.ts";
import { rulesProvider } from "./rules-provider.ts";
import { AgentSettings, ContactInput, FaqInput, OrderAction, OrderInput, PendingInput, PlaygroundInput, ProductInput, SendMessage, WorkspaceUpdate } from "./schemas.ts";
import { nightsBetween } from "./text.ts";

/** One workspace without real channels. The public demo keeps it in memory; the free beta loads and saves it in D1. */
export interface SandboxState { workspace: any; agent: AgentSettings; faqs: (Faq & { approved: boolean })[]; products: any[]; contacts: any[]; convs: any[]; orders: any[]; meta: { id: string; seq: number; num: number; play: number } }
export class SandboxError extends Error { constructor(public code: string, public status = 409, public detail?: string) { super(code); } }
export interface SandboxOptions { ai?: AiProvider | null; userId: string; members: any[]; isDemo?: boolean; blocked?: (conversation: any) => string | null; connectionName?: (conversation: any) => string | undefined }
export const DEFAULT_AGENT: AgentSettings = { agent_name: "TOB", language: "auto", tone: "friendly", customer_term: "បង", self_term: "អូន", mode: "copilot", reply_length: "short", hours: { always: true }, fallback: "អូនសុំផ្ទៀងផ្ទាត់ជាមួយបុគ្គលិកសិន រួចនឹងឆ្លើយបងវិញណា៎។", business_facts: [] };
const text = z.object({ body: z.string().trim().min(1).max(2000) }), NewChat = z.object({ name: z.string().trim().min(1).max(100), channel: z.enum(["messenger", "telegram"]), body: z.string().trim().min(1).max(2000) });
const LIMITS = { faqs: 200, products: 200, contacts: 300, convs: 100, orders: 500, messages: 2000 };

export async function handleSandbox(s: SandboxState, m: string, path: string, body: unknown, o: SandboxOptions): Promise<any> {
  const id = () => crypto.randomUUID(), now = () => new Date().toISOString(), today = localDate(s.workspace.timezone), ai = o.ai === undefined ? rulesProvider : o.ai;
  const fail = (code: string, status = 409): never => { throw new SandboxError(code, status); };
  const get = <X extends { id: string }>(l: X[], i: string | undefined) => l.find((y) => y.id === i) ?? fail("not_found", 404);
  const parse = <T extends z.ZodType>(schema: T): z.output<T> => { const r = schema.safeParse(body); if (!r.success) throw new SandboxError("validation", 422, `${r.error.issues[0]?.path.join(".")}: ${r.error.issues[0]?.message}`); return r.data; };
  const room = (k: keyof typeof LIMITS, n: number) => { if (n >= LIMITS[k]) fail("beta_limit"); };
  const add = (c: any, x: any) => { room("messages", s.convs.reduce((n, v) => n + v.messages.length, 0)); const msg = { id: id(), seq: ++s.meta.seq, direction: "out", sender: "staff", attachments: [], status: "accepted", error_code: null, created_at: now(), ...x }; c.messages.push(msg); c.last_message_at = msg.created_at; c.last_message_preview = msg.body.slice(0, 140); return msg; };
  const approved = s.faqs.filter(f => f.approved);
  const available = s.products.filter(p => p.active && (p.stock ?? 1) > 0) as CatalogItem[];
  const engine = (message: string, history: Turn[], pending: PendingRequest | null, live = false) => runEngine({ businessName: s.workspace.name, agent: s.agent, faqs: approved, catalog: available, history, message, today, pending }, live && ai?.name === rulesProvider.name ? null : ai);
  const makeOrder = (c: any, r: EngineResult) => {
    const q = r.createRequest!, p = s.products.find((x) => x.id === q.product_id), key = JSON.stringify([c.id, q.product_id, q.check_in, q.check_out, q.quantity, q.party_size, today]);
    if (!p || s.orders.some((x) => x.dedupe === key)) return; room("orders", s.orders.length);
    s.orders.unshift({ id: id(), dedupe: key, number: ++s.meta.num, kind: q.kind, status: "requested", payment_status: "unverified", check_in: q.check_in ?? null, check_out: q.check_out ?? null, party_size: q.party_size ?? null, contact_name: c.contact_name, contact_phone: null, preferences: q.preferences ?? null, total_minor: q.total_minor, currency: q.currency, source: "ai", created_at: now(), conversation_id: c.id, contact_id: c.contact_id, items: [{ name: p.name, quantity: q.quantity ?? 1, unit_price_minor: p.price_minor }], events: [{ action: "requested", at: now() }] });
  };
  const suggest = async (c: any) => {
    const seen = c.messages.filter((x: any) => !x.deleted_at && ["received", "accepted"].includes(x.status)).map((x: any): Turn => ({ role: x.direction === "in" ? "customer" : "agent", text: [x.body, x.transcript].filter(Boolean).join("\n") })), last = seen.pop(), h = seen.filter((x: Turn) => x.text); if (last?.role !== "customer") return fail("nothing_to_answer");
    // Group short fragments from the same customer turn, including transcribed voice.
    // Never merge agreement with a pending request or mask an unreadable attachment.
    const parts = [last.text];
    if (c.real && last.text && !c.pending) {
      const recent = c.messages.filter((x: any) => !x.deleted_at && ["received","accepted"].includes(x.status));
      const end = Date.parse(recent.at(-1).created_at);
      for (let j = recent.length - 2; j >= 0 && parts.length < 5; j--) {
        const prev = recent[j], text = [prev.body, prev.transcript].filter(Boolean).join("\n");
        if (prev.direction !== "in" || !text || end - Date.parse(prev.created_at) > 30000) break;
        parts.unshift(text); h.pop();
      }
    }
    const r = await engine(parts.join("\n"), h.slice(-10), c.pending, !!c.real); if (r.createRequest) { makeOrder(c, r); c.pending = null; }
    if (r.paymentReview) for (const x of s.orders) if (x.conversation_id === c.id && x.status === "requested" && x.payment_status === "unverified") x.payment_status = "review";
    c.next = r.pending; c.suggestion = { id: id(), body: r.reply, source: r.source, model_ms: r.usage?.latency_ms, facts: r.facts.map((f) => ({ id: f.id, text: f.text })), reason: r.reason ?? null, created_at: now() }; c.needs_staff = true; c.staff_reason = r.reason ?? "draft_ready";
  };
  const customerSays = async (c: any, b: string) => { add(c, { direction: "in", sender: "customer", status: "received", body: b }); c.last_inbound_at = now(); c.unread_count++; c.suggestion = null; if (c.handler === "ai" && s.agent.mode !== "manual") await suggest(c); else c.needs_staff = true; };
  const crud = <K extends "faqs" | "products">(k: K, schema: z.ZodType) => { const l = s[k] as any[]; if (m === "GET") return null; if (m === "DELETE") { const x = get(l, i); l.splice(l.indexOf(x), 1); return {}; } const b = parse(schema) as object; if (m === "PUT") { Object.assign(get(l, i), b); return { id: i }; } room(k, l.length); const x = { id: id(), ...b }; l.unshift(x); return x; };

  const u = new URL(path || "/", "http://x"), [, r, i, a] = u.pathname.split("/"), q = u.searchParams;
  switch (`${m} ${r ?? ""}`) {
    case "GET ": return s.workspace;
    case "PATCH ": Object.assign(s.workspace, Object.fromEntries(Object.entries(parse(WorkspaceUpdate)).filter(([k, v]) => v !== undefined && k in (body as object)))); return { ok: true };
    case "GET agent": return s.agent; case "PUT agent": s.agent = parse(AgentSettings); return { ok: true };
    case "GET faqs": return { faqs: s.faqs }; case "POST faqs": case "PUT faqs": case "DELETE faqs": return crud("faqs", FaqInput);
    case "GET products": return { products: s.products.map((p) => ({ ...p, photo_url: null })), photos_available: false }; case "POST products": case "PUT products": case "DELETE products": return crud("products", ProductInput);
    case "GET contacts": return { contacts: s.contacts.filter((c) => c.name.includes(q.get("q") ?? "") || c.phone?.includes(q.get("q"))).map((c) => ({ ...c, identities: s.convs.filter((v) => v.contact_id === c.id).map((v) => ({ provider: v.provider })), conversation_id: s.convs.find((v) => v.contact_id === c.id)?.id ?? null, orders: s.orders.filter((x) => x.contact_id === c.id).length })), next: null };
    case "POST contacts": room("contacts", s.contacts.length); s.contacts.unshift({ id: id(), created_at: now(), ...parse(ContactInput) }); return {};
    case "PUT contacts": { const b = parse(ContactInput); Object.assign(get(s.contacts, i), b); for (const v of s.convs) if (v.contact_id === i) v.contact_name = b.name; return {}; }
    case "DELETE contacts": s.contacts.splice(s.contacts.indexOf(get(s.contacts, i)), 1); s.convs = s.convs.filter((v) => v.contact_id !== i); return {};
    case "GET orders": return { orders: s.orders.filter((x) => !q.get("status") || x.status === q.get("status")), next: null };
    case "POST orders": {
      if (!i) {
        const b = parse(OrderInput), key = `staff:${b.client_key}`, dup = s.orders.find((x) => x.dedupe === key); if (dup) return { id: dup.id }; room("orders", s.orders.length);
        const it = b.items.map((x) => ({ p: get(s.products, x.product_id), n: x.quantity })), n = b.kind === "booking" ? nightsBetween(b.check_in!, b.check_out!) : 1; if (new Set(it.map((x) => x.p.currency)).size > 1) fail("mixed_currency", 422);
        const x = { id: id(), dedupe: key, number: ++s.meta.num, kind: b.kind, status: "requested", payment_status: "unverified", check_in: b.kind === "booking" ? b.check_in : null, check_out: b.kind === "booking" ? b.check_out : null, party_size: b.party_size ?? null, contact_name: b.contact_name, contact_phone: b.contact_phone, preferences: b.preferences, source: "staff", created_at: now(), conversation_id: null, contact_id: null, total_minor: it.reduce((t, y) => t + y.p.price_minor * y.n * n, 0), currency: it[0]!.p.currency, items: it.map((y) => ({ name: y.p.name, quantity: y.n, unit_price_minor: y.p.price_minor })), events: [{ action: "requested", at: now() }] };
        s.orders.unshift(x); return { id: x.id };
      }
      const x = get(s.orders, i), b = parse(OrderAction), from: Record<string, string[]> = { confirm: ["requested"], complete: ["confirmed"], cancel: ["requested", "confirmed"], payment_review: ["requested", "confirmed", "completed"], payment_verified: ["requested", "confirmed", "completed"] };
      if (!from[b.action]!.includes(x.status)) fail("invalid_transition"); if (b.action === "confirm" && !b.availability_checked) fail("availability_check_required", 422);
      if (b.action.startsWith("payment")) x.payment_status = b.action === "payment_review" ? "review" : "verified"; else x.status = { confirm: "confirmed", complete: "completed", cancel: "cancelled" }[b.action as "confirm"]; if (b.action === "confirm") x.confirmed_at = now();
      x.events.push({ action: b.action, at: now() }); return {};
    }
    case "GET conversations": {
      const find = q.get("q");
      if (!i) return { conversations: s.convs.filter((c) => (!q.get("channel") || c.provider === q.get("channel")) && (q.get("filter") !== "unread" || c.unread_count) && (q.get("filter") !== "staff" || c.needs_staff) && (q.get("filter") !== "mine" || c.assigned_to === o.userId) && (!find || c.contact_name.includes(find) || c.messages.some((x: any) => x.body.includes(find)))).sort((x, y) => y.last_message_at.localeCompare(x.last_message_at)).map(({ messages: _m, notes: _n, chat_id: _c, ...c }) => c), next: null };
      const c = get(s.convs, i), { messages, notes, suggestion, pending: _p, next: _x, chat_id: _c, ...rest } = c; return { conversation: { ...rest, connection_name: c.real ? o.connectionName?.(c) ?? (c.provider === "telegram" ? "Telegram" : "Facebook Page") : "Simulation", blocked: o.blocked?.(c) ?? null, window_ends_at: null }, messages, older: null, contact: get(s.contacts, c.contact_id), identities: [{ provider: c.provider }], notes, suggestion, orders: s.orders.filter((x) => x.contact_id === c.contact_id).slice(0, 5) };
    }
    case "POST conversations": {
      if (!i) { // a pretend customer; there is no real channel here
        const b = parse(NewChat); room("convs", s.convs.length); const ct = { id: id(), name: b.name, phone: null, email: null, preferences: null, tags: [], created_at: now() }; s.contacts.unshift(ct);
        const c = { id: id(), provider: b.channel, handler: "ai", status: "open", needs_staff: false, staff_reason: null, unread_count: 0, assigned_to: null, contact_name: b.name, contact_id: ct.id, last_inbound_at: now(), last_message_at: now(), last_message_preview: "", messages: [], notes: [], suggestion: null, pending: null, next: null, ai_summary: null }; s.convs.push(c); await customerSays(c, b.body); return { id: c.id };
      }
      const c = get(s.convs, i);
      switch (a) {
        case "read": c.unread_count = 0; break;
        case "takeover": c.handler = "human"; c.suggestion = null; c.needs_staff = false; c.assigned_to = o.userId; break;
        case "resume": c.handler = "ai"; c.needs_staff = false; c.staff_reason = null; break;
        case "assign": { const b = parse(z.object({ user_id: z.string().max(60).nullable() })); if (b.user_id && !o.members.some((x) => x.user_id === b.user_id)) fail("not_a_member", 422); c.assigned_to = b.user_id; break; }
        case "notes": if (c.notes.length >= 50) fail("beta_limit"); c.notes.unshift({ id: id(), body: parse(text).body, created_at: now() }); break;
        case "suggest": await suggest(c); break;
        case "summary": return fail("ai_not_configured", 503);
        case "simulate": await customerSays(c, parse(text).body); break;
        case "messages": {
          const b = parse(SendMessage), dup = c.messages.find((x: any) => x.client_key === b.client_key); if (dup) return { message: dup };
          const sug = b.suggestion_id && c.suggestion?.id === b.suggestion_id ? c.suggestion : null, x = add(c, { body: b.body, sender: "staff", client_key: b.client_key });
          if (sug) c.pending = c.next && sug.body.trim() === b.body ? c.next : c.next ? { ...c.next, stage: "collecting" } : null; else c.handler = "human";
          c.suggestion = null; c.needs_staff = false; c.staff_reason = null; c.unread_count = 0; return { message: x };
        }
        default: return fail("not_found", 404);
      }
      return { ok: true, in_flight: 0 };
    }
    case "POST messages": { const x = s.convs.flatMap((c) => c.messages).find((y: any) => y.id === i), b = parse(z.object({ outcome: z.enum(["delivered", "not_delivered"]) })); if (a !== "reconcile" || x?.status !== "unknown") return fail("not_uncertain"); x.status = b.outcome === "delivered" ? "accepted" : "failed"; x.error_code = "staff_reconciled"; return { ok: true }; }
    case "POST suggestions": for (const c of s.convs) if (c.suggestion?.id === i) c.suggestion = null; return {};
    case "GET playground": return { name: s.workspace.name, faqs: approved.length, items: available.length, facts: s.agent.business_facts.length };
    case "POST playground": { const b = parse(PlaygroundInput), p = PendingInput.safeParse(b.pending); s.meta.play++; const x = await engine(b.message, b.history, p.success ? (p.data as PendingRequest) : null); return { reply: x.reply, action: x.action, reason: x.reason ?? null, source: x.source, facts: x.facts.map((f) => ({ id: f.id, kind: f.kind, text: f.text })), pending: x.pending, would_create_request: !!x.createRequest, usage: x.usage, rejected: x.rejected ?? null, engine: ai?.name ?? "none" }; }
    case "GET connections": return { connections: [], available: { messenger: false, telegram: false }, outbound: "off" };
    case "GET members": return { members: o.members, invitations: [] }; case "GET audit": return { events: [] };
    case "GET billing": return { plan: { plan_code: "beta", name: o.isDemo ? "Demo" : "Free", status: "active", period_start: now(), period_end: null }, active: true, usage: { live: 0, live_limit: 0, live_remaining: 0, draft_today: 0, draft_limit: null, playground_today: s.meta.play, playground_limit: null }, measured: { calls: 0, input_tokens: 0, output_tokens: 0, cost_micros: 0 }, merchant_ready: false, merchant: null, invoices: [] };
    case "GET analytics": {
      const days = q.get("days") === "30" ? 30 : 7, day = (t: string | number) => localDate(s.workspace.timezone, new Date(t)), keys = Array.from({ length: days }, (_, x) => day(Date.now() - (days - 1 - x) * 864e5)), since = keys[0]!;
      const all = s.convs.flatMap((c) => c.messages.map((x: any) => ({ ...x, provider: c.provider, d: day(x.created_at) }))).filter((x) => x.d >= since), n = (f: (x: any) => boolean) => all.filter(f).length, gaps: number[] = []; let turns = 0;
      for (const c of s.convs) { let at: number | null = null; for (const x of c.messages) { if (x.direction === "in") { if (at == null) { at = Date.parse(x.created_at); if (day(x.created_at) >= since) turns++; } } else { if (at != null && day(at) >= since) gaps.push(Math.max(0, Date.parse(x.created_at) - at) / 1000); at = null; } } }
      gaps.sort((x, y) => x - y); const mid = gaps.length >> 1, done = (k: string) => s.orders.filter((x) => x.kind === k && ["confirmed", "completed"].includes(x.status) && x.confirmed_at && day(x.confirmed_at) >= since).length;
      return { days, timezone: s.workspace.timezone, messages: { inbound: n((x) => x.direction === "in"), ai_sent: n((x) => x.sender === "ai"), staff_sent: n((x) => x.sender === "staff"), problem_sends: 0 }, orders: { booking: done("booking"), order: done("order") }, pending: { pending: s.orders.filter((x) => x.status === "requested").length, needs_staff: s.convs.filter((c) => c.needs_staff).length, unread: s.convs.filter((c) => c.unread_count).length }, response: { turns, answered: gaps.length, median_seconds: gaps.length ? (gaps.length % 2 ? gaps[mid] : (gaps[mid - 1]! + gaps[mid]!) / 2) : null }, series: keys.map((d) => ({ day: d, messenger: n((x) => x.direction === "in" && x.provider === "messenger" && x.d === d), telegram: n((x) => x.direction === "in" && x.provider === "telegram" && x.d === d) })) };
    }
    default: return fail(m === "GET" ? "not_found" : "beta_unavailable", m === "GET" ? 404 : 403);
  }
}
