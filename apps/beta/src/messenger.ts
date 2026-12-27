import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { safeEqual } from "../../api/src/crypto.ts";
import { verifySignature } from "../../api/src/channels/meta.ts";
import type { App } from "./index.ts";

// Single-Page connectivity check only. No workspace routing, persistence or replies.
export const messengerPilot = new Hono<App>();
messengerPilot.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.META_VERIFY_TOKEN || !c.env.META_APP_SECRET || !/^[1-9]\d{0,24}$/.test(c.env.META_PAGE_ID ?? ""))
    return c.text("Messenger pilot disabled", 503);
  await next();
});
messengerPilot.get("/", async c => {
  const token = c.req.query("hub.verify_token"), challenge = c.req.query("hub.challenge");
  if (c.req.query("hub.mode") !== "subscribe" || !token || !await safeEqual(token, c.env.META_VERIFY_TOKEN!))
    return c.text("Forbidden", 403);
  if (!challenge || !/^\d{1,64}$/.test(challenge)) return c.text("Invalid challenge", 400);
  return c.text(challenge);
});
messengerPilot.post("/", bodyLimit({ maxSize: 1024 * 1024 }), async c => {
  const raw = new Uint8Array(await c.req.arrayBuffer());
  if (!await verifySignature(c.env, raw, c.req.header("X-Hub-Signature-256")))
    return c.text("Forbidden", 403);
  let body;
  try { body = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return c.text("Invalid JSON", 400); }
  if (body?.object !== "page" || !Array.isArray(body.entry)) return c.text("Invalid event", 400);
  let count = 0;
  for (const entry of body.entry) {
    if (entry?.id !== c.env.META_PAGE_ID || !Array.isArray(entry.messaging)) continue;
    for (const m of entry.messaging) {
      if (m?.recipient?.id === entry.id && m.sender?.id && m.sender.id !== entry.id &&
          m.message?.mid && !m.message.is_echo && !m.message.is_deleted && m.message.text === "TOB-TEST") count++;
    }
  }
  if (count) console.info(JSON.stringify({ event: "messenger_pilot_received", count }));
  return c.text("EVENT_RECEIVED");
});
