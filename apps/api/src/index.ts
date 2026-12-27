import type { Env, Ctx } from "./env.ts";
import { createApp } from "./app.ts";
import { connect } from "./db.ts";
import { providerFor } from "./gemini.ts";
import { drain, maintain } from "./jobs.ts";

const makeCtx = (env: Env): { ctx: Ctx; done: () => Promise<void> } => {
  const sql = connect(env), f: typeof fetch = (input, init) => fetch(input, init);
  return { ctx: { env, sql, fetch: f, ai: providerFor(env, f), nudge: async () => { await env.JOBS?.sendBatch([{ body: { nudge: true } }, { body: { nudge: true }, delaySeconds: 5 }]); } }, done: () => sql.end({ timeout: 5 }) };
};
const app = createApp(makeCtx);
export default {
  fetch: app.fetch,
  async queue(_batch, env) { const { ctx, done } = makeCtx(env); try { await drain(ctx); } finally { await done(); } },
  async scheduled(_event, env) { const { ctx, done } = makeCtx(env); try { await maintain(ctx); await drain(ctx, 200, 50_000); } finally { await done(); } },
} satisfies ExportedHandler<Env, { nudge: true }>;
