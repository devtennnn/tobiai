import { z } from "zod";
// No eval: it is blocked by our Content-Security-Policy and by Workers.
z.config({ jitless: true });

export const Provider = z.enum(["messenger", "telegram"]);
export type Provider = z.infer<typeof Provider>;
export const Role = z.enum(["owner", "admin", "staff"]);
export type Role = z.infer<typeof Role>;

export const Attachment = z.object({
  type: z.enum(["image", "video", "audio", "file", "location", "sticker", "contact", "other"]),
  provider_file_id: z.string().max(500).optional(), name: z.string().max(200).optional(), size: z.number().optional(),
  url: z.string().max(3000).optional(), // voice messages only; the address expires
});
export type Attachment = z.infer<typeof Attachment>;

const base = { externalChatId: z.string().min(1).max(100), at: z.string() };
/** The one normalized event format both channels are converted into. */
export const ChannelEvent = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("message"), messageId: z.string().min(1).max(300), senderId: z.string().max(100), senderName: z.string().max(200).optional(), username: z.string().max(100).optional(), automated: z.boolean().optional(), text: z.string().max(8000), attachments: z.array(Attachment).max(20) }),
  // Sent from the business side: by us (echo) or by a person in the native app.
  z.object({ ...base, type: z.literal("outbound_echo"), messageId: z.string().min(1).max(300), text: z.string().max(8000), attachments: z.array(Attachment).max(20), ownApp: z.boolean() }),
  z.object({ ...base, type: z.literal("edit"), messageId: z.string().min(1).max(300), text: z.string().max(8000) }),
  z.object({ ...base, type: z.literal("delete"), messageIds: z.array(z.string().max(300)).max(200) }),
  z.object({ ...base, type: z.literal("delivered"), messageIds: z.array(z.string().max(300)).max(500), watermark: z.string().optional() }),
  z.object({ ...base, type: z.literal("read"), watermark: z.string() }),
]);
export type ChannelEvent = z.infer<typeof ChannelEvent>;

const uuid = z.uuid();
const short = (n: number) => z.string().trim().min(1).max(n);
const optional = (n: number) => z.string().trim().max(n).nullish().transform((v) => v || null);
const date = z.iso.date();

export const BusinessType = z.enum(["hotel", "restaurant", "retail", "beauty", "clinic", "service", "other"]);
export const WorkspaceCreate = z.object({ name: short(120), business_type: BusinessType, phone: optional(40), address: optional(300), email: z.email().nullish().or(z.literal("").transform(() => null)) });
export const WorkspaceUpdate = WorkspaceCreate.partial().extend({
  timezone: z.string().max(60).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }).optional(),
  locale: z.enum(["km", "en"]).optional(), onboarding: z.object({ step: z.number().int().min(1).max(7), done: z.boolean().optional() }).optional(),
  daily_ai_spend_limit_micros: z.number().int().min(0).max(100_000_000).optional(), retention_days: z.number().int().min(30).max(1825).optional(),
});
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const Hours = z.union([z.object({ always: z.literal(true) }), z.object({ always: z.literal(false), days: z.array(z.number().int().min(0).max(6)).max(7), from: hhmm, to: hhmm })]);
export type Hours = z.infer<typeof Hours>;
export const AgentSettings = z.object({
  agent_name: short(60), language: z.enum(["auto", "km", "en"]), tone: z.enum(["friendly", "formal", "concise"]),
  customer_term: short(20), self_term: short(20), mode: z.enum(["manual", "copilot", "auto"]), reply_length: z.enum(["short", "medium"]),
  hours: Hours, fallback: short(500), business_facts: z.array(z.object({ label: short(100), value: short(1000) })).max(40),
});
export type AgentSettings = z.infer<typeof AgentSettings>;
export const FaqInput = z.object({ question: short(500), answer: short(2000), keywords: z.array(short(60)).max(30).default([]), approved: z.boolean().default(false) });
export const ProductInput = z.object({
  kind: z.enum(["product", "room"]), name: short(200), description: z.string().max(2000).default(""), aliases: z.array(short(60)).max(20).default([]),
  price_minor: z.number().int().min(0).max(1e12), currency: z.enum(["USD", "KHR"]), valid_from: date.nullish(), valid_to: date.nullish(),
  capacity: z.number().int().min(1).max(500).nullish(), stock: z.number().int().min(0).nullish(), active: z.boolean().default(true),
}).refine((p) => !p.valid_from || !p.valid_to || p.valid_to >= p.valid_from, { message: "valid_to must be after valid_from" });
export const ContactInput = z.object({ name: short(200), phone: optional(40), email: optional(200), preferences: optional(2000), tags: z.array(short(40)).max(20).default([]) });
export const OrderInput = z.object({
  kind: z.enum(["order", "booking"]), contact_id: uuid.nullish(), conversation_id: uuid.nullish(), check_in: date.nullish(), check_out: date.nullish(),
  party_size: z.number().int().min(1).max(500).nullish(), contact_name: optional(200), contact_phone: optional(40), preferences: optional(2000),
  items: z.array(z.object({ product_id: uuid, quantity: z.number().int().min(1).max(1000) })).min(1).max(30), client_key: z.string().min(8).max(100),
}).refine((o) => o.kind === "order" || (o.check_in && o.check_out && o.check_out > o.check_in), { message: "booking needs valid dates" });
export const OrderAction = z.object({ action: z.enum(["confirm", "complete", "cancel", "payment_review", "payment_verified"]), availability_checked: z.boolean().optional(), note: z.string().max(500).optional() });
export const SendMessage = z.object({ body: short(2000), client_key: z.string().min(8).max(100), suggestion_id: uuid.nullish() });
export const PlaygroundInput = z.object({ message: short(2000), history: z.array(z.object({ role: z.enum(["customer", "agent"]), text: z.string().max(2000) })).max(12).default([]), pending: z.unknown().optional() });
export const InviteInput = z.object({ email: z.email().max(200).transform((v) => v.toLowerCase()), role: z.enum(["admin", "staff"]) });

/** What the model must return. Anything else is rejected. */
export const ModelOutput = z.object({
  intent: z.enum(["greeting", "question", "clarify", "price", "order", "booking", "payment", "complaint", "negotiation", "confirmation_request", "human", "other"]),
  reply: z.string().max(2000), used_fact_ids: z.array(z.string().max(80)).max(20), needs_staff: z.boolean(), staff_reason: z.string().max(300).nullish(),
  // Models often send "" or 0 for "not stated".
  request: z.preprocess((v) => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== "" && x !== 0 && x !== null)) : v), z.object({
    kind: z.enum(["order", "booking"]), product_id: z.string().max(80).nullish(), quantity: z.number().int().min(1).max(1000).nullish(),
    check_in: z.string().max(10).nullish(), check_out: z.string().max(10).nullish(), party_size: z.number().int().min(1).max(500).nullish(), preferences: z.string().max(500).nullish(),
  }).nullish()),
});
export type ModelOutput = z.infer<typeof ModelOutput>;
/** Client-supplied booking state; only the Playground accepts it. */
export const PendingInput = z.object({ kind: z.enum(["order", "booking"]), stage: z.enum(["collecting", "awaiting_agreement"]), product_id: z.string().max(80).nullish(), quantity: z.number().int().min(1).max(1000).nullish(), check_in: z.iso.date().nullish(), check_out: z.iso.date().nullish(), party_size: z.number().int().min(1).max(500).nullish(), preferences: z.string().max(500).nullish(), total_minor: z.number().optional(), currency: z.enum(["USD", "KHR"]).optional() });
