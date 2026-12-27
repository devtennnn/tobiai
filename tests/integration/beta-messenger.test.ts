import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import worker, { type Env } from "../../apps/beta/src/index.ts";
const env = { META_PAGE_ID: "123", META_VERIFY_TOKEN: "test-only", META_APP_SECRET: "fixture" } as Env;
const url = "https://example.org/webhooks/meta";
const get = (token: string, e = env) => worker.fetch(new Request(url + "?hub.mode=subscribe&hub.challenge=456&hub.verify_token=" + token) as never, e, {} as never);
const post = (body: string, key = env.META_APP_SECRET!) => worker.fetch(new Request(url, {
  method: "POST", body, headers: { "X-Hub-Signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex") }
}) as never, env, {} as never);
it("requires configuration and the correct verification token", async () => {
  expect((await get("test-only", {} as Env)).status).toBe(503);
  expect((await get("wrong")).status).toBe(403);
  expect(await (await get("test-only")).text()).toBe("456");
});
it("rejects forged or malformed deliveries", async () => {
  expect((await post("{}", "incorrect")).status).toBe(403);
  expect((await post("{")).status).toBe(400);
});
it("only counts the exact test phrase on the configured page, without sending or logging user data", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const send = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected send"));
  const item = (id: string, text: string, echo = false) => ({ id, messaging: [{ recipient: { id }, sender: { id: "999" }, message: { mid: "a", text, is_echo: echo } }] });
  try {
    const body = JSON.stringify({ object: "page", entry: [item("123", "សួស្តី"), item("124", "TOB-TEST"), item("123", "TOB-TEST", true), item("123", "TOB-TEST")] });
    expect((await post(body)).status).toBe(200);
    expect(log.mock.calls).toEqual([[JSON.stringify({ event: "messenger_pilot_received", count: 1 })]]);
    expect(send).not.toHaveBeenCalled();
  } finally { log.mockRestore(); send.mockRestore(); }
});
