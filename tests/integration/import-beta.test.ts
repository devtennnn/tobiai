import { afterAll, beforeAll, expect, it } from "vitest";
import { DEFAULT_AGENT } from "@tob/shared";
import { ICON_HOTEL } from "@tob/shared/fixtures";
import { importBeta } from "../../scripts/import-beta.ts";
import { world, type World } from "../support/harness.ts";
let w: World; beforeAll(async () => { w = await world("tob_test_import"); }); afterAll(() => w.close());
it("moves beta knowledge to Postgres once, with automation reset", async () => {
  const u = await w.user("mover"), to = (await w.api(u, "POST", "/workspaces", { name: "Real", business_type: "hotel" })).json.id, row = (kind: string, id: string, d: object, workspace_id = "beta-1") => ({ workspace_id, kind, id, data: JSON.stringify(d) });
  const rows = [row("agent", "agent", { ...DEFAULT_AGENT, mode: "auto", agent_name: "ដារា" }), ...ICON_HOTEL.faqs.map((f) => row("faq", f.id, { ...f, approved: true })), ...ICON_HOTEL.catalog.map((p) => row("product", p.id, { ...p, active: true, stock: null })), row("contact", crypto.randomUUID(), { name: "ភ្ញៀវ", tags: [] }), row("faq", crypto.randomUUID(), { question: "other", answer: "tenant", approved: true }, "beta-2")];
  expect(await importBeta(w.sql, rows, "beta-1", to)).toEqual({ faqs: 4, products: 3, contacts: 1 }); expect((await w.api(u, "GET", `/w/${to}/agent`)).json).toMatchObject({ agent_name: "ដារា", mode: "copilot" });
  expect((await w.api(u, "POST", `/w/${to}/playground`, { message: "មានចំណតឡានទេ?" })).json.reply).toBe(ICON_HOTEL.faqs[0]!.answer); await expect(importBeta(w.sql, rows, "beta-1", to)).rejects.toThrow("not empty");
});
