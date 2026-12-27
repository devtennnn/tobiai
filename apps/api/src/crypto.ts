const enc = new TextEncoder();
export const b64 = (b: ArrayBuffer | Uint8Array) => { let s = ""; for (const x of new Uint8Array(b as ArrayBuffer)) s += String.fromCharCode(x); return btoa(s); };
export const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const randomToken = (bytes = 32) => b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export async function hmac(key: string, data: string | Uint8Array): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, typeof data === "string" ? enc.encode(data) : (data as BufferSource));
}
/** Constant-time comparison: both sides are hashed to equal length first. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const p = new Uint8Array(x), q = new Uint8Array(y); let d = 0;
  for (let i = 0; i < p.length; i++) d |= p[i]! ^ q[i]!;
  return d === 0;
}
export interface Sealed { ciphertext: string; iv: string; key_version: number }
async function keyFor(keys: string, version?: number) {
  const map = JSON.parse(keys) as Record<string, string>;
  const v = version ?? Math.max(...Object.keys(map).map(Number)), raw = map[String(v)];
  if (!raw) throw new Error("unknown_key_version");
  const bytes = unb64(raw); if (bytes.length !== 32) throw new Error("bad_key_length");
  return { v, key: await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]) };
}
/** AES-256-GCM. `aad` binds the ciphertext to its row, so it cannot be moved to another tenant. */
export async function seal(keys: string, plain: string, aad: string): Promise<Sealed> {
  const { v, key } = await keyFor(keys), iv = crypto.getRandomValues(new Uint8Array(12));
  return { ciphertext: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, enc.encode(plain))), iv: b64(iv), key_version: v };
}
export async function open(keys: string, s: Sealed, aad: string): Promise<string> {
  const { key } = await keyFor(keys, s.key_version);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: enc.encode(aad) }, key, unb64(s.ciphertext)));
}
