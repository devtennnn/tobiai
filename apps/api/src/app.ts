import { Hono } from "hono";
import { HttpError, log, type Ctx } from "./env.ts";
import type { AppEnv } from "./http.ts";
import { business, media } from "./routes/business.ts";
import { connections } from "./routes/connections.ts";
import { inbox } from "./routes/inbox.ts";
import { webhooks } from "./routes/webhooks.ts";
import { workspace } from "./routes/workspace.ts";

/** `makeCtx` is injected so tests can supply a stub fetch and a shared database pool. */
export function createApp(makeCtx: (env: AppEnv["Bindings"]) => { ctx: Ctx; done?: () => Promise<void> }) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    const id = crypto.randomUUID(), started = Date.now(), { ctx, done } = makeCtx(c.env);
    c.set("ctx", ctx);
    try { await next(); } finally { if (done) { try { c.executionCtx.waitUntil(done()); } catch { await done(); } } }
    c.header("x-request-id", id); c.header("x-content-type-options", "nosniff"); c.header("referrer-policy", "no-referrer");
    if (c.req.path.startsWith("/api")) c.header("cache-control", "no-store");
    // Path templates only: query strings may hold OAuth codes.
    log("info", "request", { id, method: c.req.method, path: c.req.path.replace(/[0-9a-f-]{36}|[\w-]{20,}/g, ":id"), status: c.res.status, ms: Date.now() - started });
  });
  app.onError((e, c) => {
    if (e instanceof HttpError) return c.json({ error: e.code, message: e.message }, e.status);
    log("error", "unhandled", { name: e.name, code: String((e as { code?: string }).code ?? ""), path: c.req.path.replace(/[0-9a-f-]{36}|[\w-]{20,}/g, ":id") });
    return c.json({ error: "internal" }, 500);
  });
  app.notFound((c) => c.json({ error: "not_found" }, 404));
  app.get("/health", async (c) => {
    try { const [r] = await c.var.ctx.sql<{ oldest: number; dead: number }[]>`select coalesce(extract(epoch from now() - min(run_after) filter (where status = 'pending' and run_after <= now())), 0)::int oldest, count(*) filter (where status = 'dead')::int dead from job_outbox where status in ('pending','dead')`; return c.json({ ok: r!.oldest < 300, queue: r!.oldest < 300 ? "ok" : "delayed" }, r!.oldest < 300 ? 200 : 503); }
    catch { return c.json({ ok: false, database: "unreachable" }, 503); }
  });
  app.route("/webhooks", webhooks); app.route("/media", media);
  app.route("/api", workspace); app.route("/api", connections); app.route("/api", inbox); app.route("/api", business);
  return app;
}
