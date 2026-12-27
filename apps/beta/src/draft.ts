/** Prepares a draft when an allowed test customer writes. A draft is never sent from here: a person must press Send. */
import { handleSandbox, rulesProvider, SandboxError, type AiProvider } from "@tob/shared";
import type { Env as ApiEnv } from "../../api/src/env.ts";
import { providerFor } from "../../api/src/gemini.ts";
import { log } from "./channel.ts";
import type { Env } from "./index.ts";
import { load, save } from "./store.ts";

export async function limited(db: D1Database, key: string, max: number, seconds: number) {
  const w = Math.floor(Date.now() / 1000 / seconds), r = await db.prepare("INSERT INTO rate_limits(key, window, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window = ?2 THEN count + 1 ELSE 1 END, window = ?2 RETURNING count").bind(key, w).first<{ count: number }>();
  return r!.count > max;
}
/** Gemini is optional, capped per workspace (so one cannot use up everyone's share) and across the whole service; beyond the cap the labelled rule engine answers. */
export async function aiFor(e: Env, ws: string): Promise<AiProvider> {
  if (!e.GEMINI_API_KEY || (await limited(e.DB, `gemini:${ws}`, Number(e.GEMINI_CALLS_PER_WORKSPACE ?? 50), 86400)) || (await limited(e.DB, "gemini", Number(e.GEMINI_CALLS_PER_DAY ?? 200), 86400))) return rulesProvider;
  return providerFor({ GEMINI_API_KEY: e.GEMINI_API_KEY, GEMINI_MODEL: e.GEMINI_MODEL, APP_ENV: "staging" } as ApiEnv, (i, o) => fetch(i, o)) ?? rulesProvider;
}
const PAUSE_MS = 2500; // customers often send several short messages in a row
/** `message` is the provider id of the customer message that triggered this. Anything newer cancels it. */
export async function autoDraft(e: Env, ws: string, conversation: { connection_id: string; chat_id: string }, message: string): Promise<void> {
  await new Promise((r) => setTimeout(r, PAUSE_MS)); let ai: AiProvider | null = null;
  for (let i = 0; i < 6; i++) {
    const l = await load(e.DB, ws), c = l?.state.convs.find((x) => x.real && x.connection_id === conversation.connection_id && x.chat_id === conversation.chat_id);
    // Only consenting test chats, only while the AI is on, only for the newest message, and never over an existing draft.
    if (!l || !c?.send_allowed || c.handler !== "ai" || l.state.agent.mode === "manual" || c.suggestion || c.messages.filter((m: any) => !m.deleted_at).at(-1)?.tg_id !== message) return;
    if (!ai) { const real = await aiFor(e, ws); let first: ReturnType<AiProvider["generate"]> | undefined; ai = { name: real.name, generate: (a) => (first ??= real.generate(a)) }; } // one paid call, even if saving has to be retried
    try { await handleSandbox(l.state, "POST", `/conversations/${c.id}/suggest`, undefined, { ai, userId: "", members: [] }); } catch (x) { if (x instanceof SandboxError) return; throw x; }
    if (await save(e.DB, ws, l)) return;
  }
  log("draft_not_saved");
}
