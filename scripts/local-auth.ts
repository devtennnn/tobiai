import { createServer } from "node:http";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { Sql } from "postgres";
/** LOCAL ONLY stand-in for Supabase Auth, for machines without Docker. Mail is kept in memory at /dev/mail. */
export function startLocalAuth(sql: Sql, secret: string, port = 54321, webOrigin = "http://localhost:5173") {
  const key = new TextEncoder().encode(secret), refresh = new Map<string, string>(), links = new Map<string, { uid: string; type: string }>(), mail: { to: string; type: string; url: string }[] = [], base = `http://localhost:${port}`;
  const hash = (p: string, salt = randomBytes(16).toString("hex")) => `${salt}:${scryptSync(p, salt, 32).toString("hex")}`;
  const check = (p: string, h: string) => { const [s, v] = h.split(":"); return timingSafeEqual(scryptSync(p, s!, 32), Buffer.from(v!, "hex")); };
  const user = (u: { id: string; email: string; email_confirmed_at: Date | null; created_at: Date }) => ({ id: u.id, aud: "authenticated", role: "authenticated", email: u.email, email_confirmed_at: u.email_confirmed_at, created_at: u.created_at, app_metadata: {}, user_metadata: {}, identities: [{ id: u.id }] });
  const byId = async (id: string) => (await sql<any[]>`select * from auth.users where id = ${id}`)[0];
  const session = async (u: any) => { const access_token = await new SignJWT({ email: u.email, role: "authenticated" }).setProtectedHeader({ alg: "HS256" }).setSubject(u.id).setIssuer(`${base}/auth/v1`).setAudience("authenticated").setIssuedAt().setExpirationTime("1h").sign(key); const refresh_token = randomUUID(); refresh.set(refresh_token, u.id); return { access_token, refresh_token, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: user(u) }; };
  const send = (u: any, type: string, to: string | null) => { const token = randomUUID(); links.set(token, { uid: u.id, type }); const url = `${base}/auth/v1/verify?token=${token}&redirect_to=${encodeURIComponent(to ?? webOrigin)}`; mail.unshift({ to: u.email, type, url }); console.log(`[local mail] ${type} → ${url}`); };
  return createServer(async (req, res) => {
    const url = new URL(req.url!, base), out = (s: number, b: unknown) => { res.writeHead(s, { "content-type": "application/json", "access-control-allow-origin": webOrigin, "access-control-allow-headers": "*,authorization,apikey,content-type,x-client-info,x-supabase-api-version", "access-control-allow-methods": "*" }).end(JSON.stringify(b)); };
    const fail = (s: number, c: string) => out(s, { code: s, error_code: c, msg: c });
    try {
      if (req.method === "OPTIONS") return out(200, {}); if (url.pathname === "/dev/mail") return out(200, mail);
      let raw = ""; for await (const c of req) raw += c; const b = raw ? JSON.parse(raw) : {}, p = url.pathname.replace("/auth/v1", ""), to = url.searchParams.get("redirect_to");
      const current = async () => { const { payload } = await jwtVerify((req.headers.authorization ?? "").slice(7), key); return byId(payload.sub!); };
      if (p === "/signup") { if ((b.password ?? "").length < 8) return fail(422, "weak_password"); const [u] = await sql<any[]>`insert into auth.users(email, encrypted_password) values (${String(b.email).toLowerCase()}, ${hash(b.password)}) on conflict do nothing returning *`; if (u) send(u, "signup", to); return out(200, u ? user(u) : { ...user({ id: randomUUID(), email: b.email, email_confirmed_at: null, created_at: new Date() }), identities: [] }); }
      if (p === "/token") {
        if (url.searchParams.get("grant_type") === "refresh_token") { const id = refresh.get(b.refresh_token); if (!id) return fail(400, "refresh_token_not_found"); refresh.delete(b.refresh_token); return out(200, await session(await byId(id))); }
        const [u] = await sql<any[]>`select * from auth.users where email = ${String(b.email).toLowerCase()}`; if (!u?.encrypted_password || !check(b.password ?? "", u.encrypted_password)) return fail(400, "invalid_credentials"); if (!u.email_confirmed_at) return fail(400, "email_not_confirmed"); return out(200, await session(u));
      }
      if (p === "/verify") { const l = links.get(url.searchParams.get("token") ?? ""); if (!l) { res.writeHead(303, { location: `${to}#error=access_denied&error_code=otp_expired` }).end(); return; } links.delete(url.searchParams.get("token")!); await sql`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = ${l.uid}`; const s = await session(await byId(l.uid)); res.writeHead(303, { location: `${to}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&expires_at=${s.expires_at}&token_type=bearer&type=${l.type}` }).end(); return; }
      if (p === "/recover" || p === "/resend") { const [u] = await sql<any[]>`select * from auth.users where email = ${String(b.email).toLowerCase()}`; if (u && (p === "/recover" || !u.email_confirmed_at)) send(u, p === "/recover" ? "recovery" : "signup", to); return out(200, {}); }
      if (p === "/user") { const u = await current(); if (!u) return fail(401, "bad_jwt"); if (req.method === "PUT" && b.password) { if (b.password.length < 8) return fail(422, "weak_password"); await sql`update auth.users set encrypted_password = ${hash(b.password)} where id = ${u.id}`; } return out(200, user(u)); }
      if (p === "/logout") return out(200, {});
      return fail(404, "not_found");
    } catch { return fail(401, "bad_jwt"); }
  }).listen(port);
}
export const hashPassword = (p: string) => { const s = randomBytes(16).toString("hex"); return `${s}:${scryptSync(p, s, 32).toString("hex")}`; };
