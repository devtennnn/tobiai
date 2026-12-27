/** Sessions, sign-in keys and request parsing. */
import type { Context } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import { randomToken, sha256 } from "../../api/src/crypto.ts";
import { fail, now } from "./channel.ts";
import type { App } from "./index.ts";

export const COOKIE = "__Host-tob_beta";
export const ipKey = async (c: Context<App>) => (await sha256(`ip:${new Date().toISOString().slice(0, 10)}:${c.req.header("cf-connecting-ip") ?? "local"}`)).slice(0, 24);
export async function json(c: Context<App>): Promise<unknown> {
  if (!c.req.header("content-type")?.includes("application/json")) return undefined; const t = await c.req.text(); if (t.length > 100_000) fail("too_large", 413); try { return JSON.parse(t); } catch { return fail("invalid_json", 400); }
}
export async function parse<T extends z.ZodType>(c: Context<App>, s: T): Promise<z.output<T>> { const r = s.safeParse(await json(c)); return r.success ? r.data : fail("validation", 422); }
export async function signIn(c: Context<App>, user: string) {
  const token = randomToken(); await c.env.DB.batch([c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()), c.env.DB.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(await sha256(token), user, new Date(Date.now() + 30 * 864e5).toISOString())]);
  setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: "Strict", path: "/", maxAge: 30 * 86400 });
}
/** Easy to copy by hand: 25 letters and digits without look-alikes, about 123 bits. Only its hash is stored. */
export function newKey() { const A = "ABCDEFGHJKMNPQRSTVWXYZ23456789", out: string[] = []; while (out.length < 25) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 240 && out.length < 25) out.push(A[b % 30]!); return `TOB-${out.join("").match(/.{5}/g)!.join("-")}`; }
export const normal = (k: string) => k.toUpperCase().replace(/[^A-Z0-9]/g, "");
