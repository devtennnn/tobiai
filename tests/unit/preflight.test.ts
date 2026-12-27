import { expect, it } from "vitest";
import { compare, type Allow } from "../../scripts/preflight.ts";
import { open, seal } from "../../apps/api/src/crypto.ts";
const a: Allow = { worker: "tob-ai-staging", origin: "https://s", supabase_ref: "ref", hyperdrive_id: "h", queue: "q", r2_bucket: "b", meta_app_id: "1", telegram_bot_id: "2", cloudflare_account_id: "c" };
const p: Allow = { ...a, worker: "tob-ai-production", origin: "https://p", supabase_ref: "p", hyperdrive_id: "ph", queue: "pq", r2_bucket: "pb", meta_app_id: "9", telegram_bot_id: "8" };
it("preflight blocks unknown, empty and shared targets", () => { expect(compare(a, a, p)).toEqual([]); expect(compare(a, { ...a, supabase_ref: "someone-else" }, p)).toHaveLength(1); expect(compare({ ...a, origin: "" }, a, p)).toHaveLength(1); expect(compare(a, a, { ...p, telegram_bot_id: "2" })).toHaveLength(1); });
it("credentials are bound to their row and survive key rotation", async () => {
  const k = (n: number) => Buffer.alloc(32, n).toString("base64"), one = JSON.stringify({ 1: k(1) }), two = JSON.stringify({ 1: k(1), 2: k(2) }), s = await seal(one, "tok", "connection:A");
  expect(await open(two, s, "connection:A")).toBe("tok"); expect((await seal(two, "x", "a")).key_version).toBe(2); await expect(open(two, s, "connection:B")).rejects.toBeTruthy();
});
