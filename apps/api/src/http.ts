import type { Context, MiddlewareHandler } from "hono";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import type { Role } from "@tob/shared";
import { HttpError, type Ctx, type Env } from "./env.ts";
import { rateLimit } from "./db.ts";

export type Vars = { ctx: Ctx; userId: string; email: string; ws: string; role: Role };
export type AppEnv = { Bindings: Env; Variables: Vars };
export type C = Context<AppEnv>;

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>(); // public keys only
export async function verifyToken(env: Env, token: string): Promise<{ sub: string; email: string }> {
  const opts = { issuer: `${env.SUPABASE_URL}/auth/v1`, audience: "authenticated" };
  let payload;
  try {
    if (env.APP_ENV === "local" && env.SUPABASE_JWT_SECRET) ({ payload } = await jwtVerify(token, new TextEncoder().encode(env.SUPABASE_JWT_SECRET), { ...opts, algorithms: ["HS256"] }));
    else {
      let set = jwks.get(env.SUPABASE_URL); if (!set) jwks.set(env.SUPABASE_URL, (set = createRemoteJWKSet(new URL(`${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`))));
      ({ payload } = await jwtVerify(token, set, { ...opts, algorithms: ["ES256", "RS256", "EdDSA"] }));
    }
  } catch { throw new HttpError(401, "invalid_session"); }
  if (!payload.sub || !z.uuid().safeParse(payload.sub).success || payload.is_anonymous || payload.role !== "authenticated") throw new HttpError(401, "invalid_session");
  return { sub: payload.sub, email: String(payload.email ?? "").toLowerCase() };
}
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Sessions travel only in the Authorization header, so a cross-site page cannot ride on them. Origin is still checked.
  if (c.req.method !== "GET") { const o = c.req.header("origin"); if (o && o !== c.env.APP_ORIGIN) throw new HttpError(403, "bad_origin"); }
  const h = c.req.header("authorization"); if (!h?.startsWith("Bearer ")) throw new HttpError(401, "sign_in_required");
  const u = await verifyToken(c.env, h.slice(7)); c.set("userId", u.sub); c.set("email", u.email);
  await next();
};
/** Checks membership on every request; a role removed a second ago stops working now. */
export const member = (min: Role = "staff"): MiddlewareHandler<AppEnv> => async (c, next) => {
  const ws = c.req.param("ws") ?? ""; if (!z.uuid().safeParse(ws).success) throw new HttpError(404, "not_found");
  const [m] = await c.var.ctx.sql<{ role: Role }[]>`select role, now() from memberships where workspace_id = ${ws} and user_id = ${c.var.userId}`; // now() keeps Hyperdrive from ever caching this
  if (!m) throw new HttpError(404, "not_found"); // do not reveal that the workspace exists
  c.set("ws", ws); c.set("role", m.role); need(c, min);
  await next();
};
const rank = { staff: 0, admin: 1, owner: 2 };
export function need(c: C, min: Role) { if (rank[c.var.role] < rank[min]) throw new HttpError(403, "role_required"); }
export const isPlatformAdmin = (c: C) => (c.env.PLATFORM_ADMIN_USER_IDS ?? "").split(",").map((s) => s.trim()).includes(c.var.userId);

export async function readLimited(req: Request, max: number): Promise<Uint8Array> {
  if (Number(req.headers.get("content-length") ?? 0) > max) throw new HttpError(413, "too_large");
  const reader = req.body?.getReader(); if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; if (n > max) { await reader.cancel(); throw new HttpError(413, "too_large"); } chunks.push(value); }
  const out = new Uint8Array(n); let o = 0; for (const x of chunks) { out.set(x, o); o += x.length; } return out;
}
export async function body<T extends z.ZodType>(c: C, schema: T): Promise<z.output<T>> {
  if (!c.req.header("content-type")?.includes("application/json")) throw new HttpError(415, "json_required");
  let raw: unknown; try { raw = JSON.parse(new TextDecoder().decode(await readLimited(c.req.raw, 100_000))); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, "invalid_json"); }
  const r = schema.safeParse(raw); if (!r.success) { const i = r.error.issues[0]; throw new HttpError(422, "validation", `${i?.path.join(".") || "body"}: ${i?.message ?? "invalid"}`); }
  return r.data;
}
export function uuidParam(c: C, name = "id"): string { const v = c.req.param(name) ?? ""; if (!z.uuid().safeParse(v).success) throw new HttpError(404, "not_found"); return v; }
export async function limit(c: C, name: string, n: number, seconds: number) { if (!(await rateLimit(c.var.ctx.sql, `${name}:${c.var.userId}`, n, seconds))) throw new HttpError(429, "rate_limited"); }
export const found = <T>(v: T | undefined | null): T => { if (v == null) throw new HttpError(404, "not_found"); return v; };
