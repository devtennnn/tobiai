import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import type { Sql } from "postgres";
import { rulesProvider, type AiProvider } from "@tob/shared";
import { ICON_HOTEL } from "@tob/shared/fixtures";
import { createApp } from "../../apps/api/src/app.ts";
import { connect } from "../../apps/api/src/db.ts";
import type { Ctx, Env } from "../../apps/api/src/env.ts";
import { drain } from "../../apps/api/src/jobs.ts";

const JWT_SECRET = "local-test-secret-local-test-secret-0000";
export const META = { app: "9001", secret: "meta-test-secret", verify: "meta-verify" }, TG = { bot: "777", secret: "tg-hook-secret" };
export interface Call { url: string; method: string; body: any }
export interface World { sql: Sql; env: Env; ctx: Ctx; calls: Call[]; sends: () => Call[]; respond: (h: (c: Call) => Response | Promise<Response> | undefined) => void; api: (user: User | null, method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>; raw: (path: string, init: RequestInit) => Promise<Response>; user: (name: string) => Promise<User>; drain: () => Promise<number>; close: () => Promise<void>; setAi: (p: AiProvider | null) => void }
export interface User { id: string; email: string; token: string }

export async function world(db: string): Promise<World> {
  execFileSync("bash", ["scripts/local-db.sh", db], { stdio: ["ignore", "ignore", "inherit"] });
  const env: Env = {
    APP_ENV: "local", APP_ORIGIN: "http://localhost:5173", SUPABASE_URL: "http://localhost:54321", SUPABASE_JWT_SECRET: JWT_SECRET, DATABASE_URL: `postgres://tob:tob_local_only@127.0.0.1:${process.env.PGPORT ?? 54329}/${db}`,
    CREDENTIAL_KEYS: JSON.stringify({ 1: Buffer.alloc(32, 1).toString("base64") }), META_APP_ID: META.app, META_APP_SECRET: META.secret, META_VERIFY_TOKEN: META.verify, META_GRAPH_VERSION: "v27.0",
    TELEGRAM_BOT_TOKEN: `${TG.bot}:TEST`, TELEGRAM_BOT_USERNAME: "tob_test_bot", TELEGRAM_WEBHOOK_SECRET: TG.secret, OUTBOUND_MODE: "live", MEDIA_SIGNING_KEY: "media-key",
  };
  const sql = connect(env, 8), calls: Call[] = []; let handler: Parameters<World["respond"]>[0] = () => undefined, mid = 1000;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), raw = init?.body, call: Call = { url, method: init?.method ?? "GET", body: raw instanceof URLSearchParams ? Object.fromEntries(raw) : raw ? JSON.parse(String(raw)) : null }; calls.push(call);
    const custom = await handler(call); if (custom) return custom;
    if (url.includes("/getBusinessConnection")) { const id = call.body.business_connection_id; return Response.json({ ok: true, result: { id, user: { id: Number(id.replace(/\D/g, "")) }, user_chat_id: 1, date: 1, is_enabled: true, rights: { can_reply: true } } }); }
    if (url.includes("/sendMessage")) return Response.json({ ok: true, result: { message_id: ++mid } });
    if (url.includes("/messages?")) return Response.json({ recipient_id: call.body.recipient.id, message_id: `m_${++mid}` });
    if (url.includes("subscribed_apps")) return Response.json({ success: true });
    throw new Error(`unexpected outbound call: ${url}`);
  }) as typeof fetch;
  const ctx: Ctx = { env, sql, fetch: fakeFetch, ai: rulesProvider, nudge: async () => {} }, app = createApp(() => ({ ctx }));
  const raw: World["raw"] = async (path, init) => app.fetch(new Request(`http://localhost:8787${path}`, init), env);
  return {
    sql, env, ctx, calls, raw, sends: () => calls.filter((c) => c.url.includes("/sendMessage") || (c.url.includes("/messages?") && c.method === "POST")), respond: (h) => { handler = h; }, setAi: (p) => { ctx.ai = p; },
    async api(user, method, path, body) { const r = await raw(`/api${path}`, { method, headers: { ...(user ? { authorization: `Bearer ${user.token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, json: await r.json().catch(() => null) }; },
    async user(name) {
      const id = randomUUID(), email = `${name}@example.test`; await sql`insert into auth.users(id, email, email_confirmed_at) values (${id}, ${email}, now())`;
      const token = await new SignJWT({ email, role: "authenticated" }).setProtectedHeader({ alg: "HS256" }).setSubject(id).setIssuer(`${env.SUPABASE_URL}/auth/v1`).setAudience("authenticated").setExpirationTime("1h").sign(new TextEncoder().encode(JWT_SECRET));
      return { id, email, token };
    },
    async drain() { let n = 0; for (let i = 0; i < 10; i++) { await sql`update job_outbox set run_after = now() where status = 'pending' and kind <> 'send'`; const k = await drain(ctx); n += k; if (!k) break; } return n; },
    close: () => sql.end(),
  };
}
/** A tenant with ICON HOTEL knowledge and one connected channel per requested provider. */
export async function tenant(w: World, name: string, o: { mode?: string; plan?: string; page?: string; tg?: string } = {}) {
  const user = await w.user(name), { json } = await w.api(user, "POST", "/workspaces", { name, business_type: "hotel" }), ws = json.id as string;
  if (o.plan !== "trial") await w.sql`update subscriptions set plan_code = ${o.plan ?? "sales_agent"}, status = 'active', period_end = now() + interval '1 month' where workspace_id = ${ws}`;
  await w.api(user, "PUT", `/w/${ws}/agent`, { ...ICON_HOTEL.agent, mode: o.mode ?? "copilot" });
  for (const f of ICON_HOTEL.faqs) await w.api(user, "POST", `/w/${ws}/faqs`, { question: f.question, answer: f.answer, keywords: f.keywords, approved: true });
  for (const { id: _, ...p } of ICON_HOTEL.catalog) await w.api(user, "POST", `/w/${ws}/products`, p);
  const conn = async (provider: string, app: string, ext: string, owner: string | null, rights: object) => { const [r] = await w.sql<{ id: string }[]>`insert into channel_connections(workspace_id, provider, app_id, external_id, external_owner_id, display_name, automation_enabled, rights) values (${ws}, ${provider}, ${app}, ${ext}, ${owner}, ${name}, true, ${w.sql.json(rights as never)}) returning id`; return r!.id; };
  const page = o.page ? await conn("messenger", META.app, o.page, "fbuser", {}) : null, tg = o.tg ? await conn("telegram", TG.bot, `bc${o.tg}`, o.tg, { can_reply: true }) : null;
  if (page) { const { seal } = await import("../../apps/api/src/crypto.ts"); const s = await seal(w.env.CREDENTIAL_KEYS, `page-token-${o.page}`, `connection:${page}`); await w.sql`insert into connection_credentials values (${page}, ${s.ciphertext}, ${s.iv}, ${s.key_version})`; }
  return { user, ws, page, tg };
}
export const metaPost = (w: World, body: unknown, sig?: string) => { const raw = JSON.stringify(body); return w.raw("/webhooks/meta", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig ?? `sha256=${createHmac("sha256", META.secret).update(raw).digest("hex")}` } }); };
export const metaMsg = (page: string, user: string, mid: string, text: string, extra: object = {}) => ({ object: "page", entry: [{ id: page, time: Date.now(), messaging: [{ sender: { id: user }, recipient: { id: page }, timestamp: Date.now(), message: { mid, text, ...extra } }] }] });
let update = 1;
export const tgPost = (w: World, u: object, secret = TG.secret, id = ++update) => w.raw("/webhooks/telegram", { method: "POST", body: JSON.stringify({ update_id: id, ...u }), headers: { "x-telegram-bot-api-secret-token": secret } });
export const tgMsg = (bc: string, chat: number, id: number, text: string, from = chat, extra: object = {}) => ({ message_id: id, business_connection_id: bc, from: { id: from, first_name: "សុខា" }, chat: { id: chat, type: "private", first_name: "សុខា" }, date: Math.floor(Date.now() / 1000), text, ...extra });
export const conversations = async (w: World, t: { user: User; ws: string }) => (await w.api(t.user, "GET", `/w/${t.ws}/conversations`)).json.conversations as any[];
export const detail = async (w: World, t: { user: User; ws: string }, id: string) => (await w.api(t.user, "GET", `/w/${t.ws}/conversations/${id}`)).json;
