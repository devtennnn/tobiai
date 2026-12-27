/** Local stack without Docker or cloud accounts: Postgres + auth stand-in + API + job loop + Vite. */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer as createVite } from "vite";
import { createApp } from "../apps/api/src/app.ts";
import { connect } from "../apps/api/src/db.ts";
import type { Env } from "../apps/api/src/env.ts";
import { providerFor } from "../apps/api/src/gemini.ts";
import { drain, maintain } from "../apps/api/src/jobs.ts";
import { startLocalAuth } from "./local-auth.ts";

const vars: Record<string, string> = {}, file = process.env.TOB_ENV_FILE ?? ".env.local";
if (existsSync(file)) for (const l of readFileSync(file, "utf8").split("\n")) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m?.[2]) vars[m[1]!] = m[2].replace(/^(['"])(.*)\1$/, "$2"); }
const secret = randomBytes(32).toString("hex"); // sessions end when the dev server stops
const env = { DATABASE_URL: `postgres://tob:tob_local_only@127.0.0.1:${process.env.PGPORT ?? 54329}/${process.env.TOB_DB ?? "tob_local"}`, APP_ORIGIN: "http://localhost:5173", CREDENTIAL_KEYS: JSON.stringify({ 1: randomBytes(32).toString("base64") }), MEDIA_SIGNING_KEY: randomBytes(32).toString("hex"), OUTBOUND_MODE: "off", ...vars, APP_ENV: "local", SUPABASE_URL: "http://localhost:54321", SUPABASE_JWT_SECRET: secret } as Env;
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(env.DATABASE_URL!)) throw new Error("dev server only runs against a local database");
const files = new Map<string, { data: Uint8Array; type: string }>(); // in-memory stand-in for R2
env.MEDIA = { put: async (k: string, d: Uint8Array, o: any) => void files.set(k, { data: d, type: o.httpMetadata.contentType }), delete: async (k: string) => void files.delete(k), get: async (k: string) => { const f = files.get(k); return f ? { body: f.data, httpMetadata: { contentType: f.type } } : null; } } as unknown as R2Bucket;
const sql = connect(env, 10); let busy = false;
const ctx = { env, sql, fetch: globalThis.fetch, ai: providerFor(env, globalThis.fetch), nudge: async () => {} };
const quiet = console.info; console.info = (s: string) => { if (!String(s).includes('"event":"request"')) quiet(s); };
const app = createApp(() => ({ ctx }));
setInterval(async () => { if (busy) return; busy = true; try { await drain(ctx); } catch (e) { console.error("jobs", (e as Error).message); } finally { busy = false; } }, 1000);
setInterval(() => void maintain(ctx).catch(() => {}), 60_000);
startLocalAuth(sql, secret);
createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const h = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") h.set(k, v);
  const r = await app.fetch(new Request(`http://localhost:8787${req.url}`, { method: req.method, headers: h, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8787, "127.0.0.1");
const vite = await createVite({ root: "apps/web", server: { port: 5173, strictPort: true } }); await vite.listen();
console.log(`TOB AI local → http://localhost:5173  (mail: http://localhost:54321/dev/mail, AI: ${ctx.ai?.name}, outbound: ${env.OUTBOUND_MODE})`);
