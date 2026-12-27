import { expect, it } from "vitest";
import { runEngine } from "@tob/shared";
import { ICON_HOTEL } from "@tob/shared/fixtures";
import type { Env } from "../../apps/api/src/env.ts";
import { providerFor } from "../../apps/api/src/gemini.ts";
const input = (message: string) => ({ businessName: "Icon", agent: ICON_HOTEL.agent, faqs: ICON_HOTEL.faqs, catalog: ICON_HOTEL.catalog, history: [{ role: "agent" as const, text: "old" }, { role: "customer" as const, text: "សួស្តី" }], message, today: "2026-12-27", pending: null });
const env = { GEMINI_API_KEY: "test-key", APP_ENV: "staging" } as Env;
it("sends minimal data, keeps the key out of the URL, records cost", async () => {
  let url = "", init: RequestInit = {}; const reply = { intent: "question", reply: "មានចំណតឡានបង។", used_fact_ids: [`faq:${ICON_HOTEL.faqs[0]!.id}`], needs_staff: false };
  const f = (async (u: string, i: RequestInit) => { url = u; init = i; return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } }); }) as unknown as typeof fetch;
  const r = await runEngine(input("មានចំណតឡានទេ?"), providerFor(env, f)); expect(r).toMatchObject({ action: "reply", source: "model", usage: { cost_micros: 400, model: "gemini-3.1-flash-lite" } });
  expect(url).not.toContain("test-key"); const b = JSON.parse(String(init.body)); expect(b.contents[0].role).toBe("user"); expect(b.generationConfig.responseJsonSchema.required).toContain("needs_staff");
});
it("errors, truncated JSON and a missing key never produce an unverified answer", async () => {
  const http = (async () => new Response("", { status: 503 })) as unknown as typeof fetch, cut = (async () => Response.json({ candidates: [{ content: { parts: [{ text: '{"intent":"qu' }] } }] })) as unknown as typeof fetch;
  for (const f of [http, cut]) expect((await runEngine(input("មានអាងហែលទឹកទេ?"), providerFor(env, f))).action).toBe("handoff");
  expect(providerFor({ APP_ENV: "production" } as Env, http)).toBeNull();
});
