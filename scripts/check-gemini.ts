/** Live Khmer quality check with fictional data. Costs a fraction of a cent. Usage: npx tsx scripts/check-gemini.ts
 *  Reads GEMINI_API_KEY from .env.local. Sends nothing to customers. */
import { existsSync, readFileSync } from "node:fs";
import { runEngine, type PendingRequest, type Turn } from "@tob/shared";
import { ICON_HOTEL } from "@tob/shared/fixtures";
import type { Env } from "../apps/api/src/env.ts";
import { providerFor } from "../apps/api/src/gemini.ts";
const vars = existsSync(".env.local") ? Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").map((l) => l.match(/^([A-Z_]+)=(.+)$/)).filter((m) => !!m).map((m) => [m![1], m![2]])) : {};
if (!vars.GEMINI_API_KEY) throw new Error("Put GEMINI_API_KEY in .env.local first");
const ai = providerFor({ ...vars, APP_ENV: "staging" } as unknown as Env, fetch); let fail = 0, cost = 0, history: Turn[] = [], pending: PendingRequest | null = null;
const ask = async (message: string, name: string, ok: (r: Awaited<ReturnType<typeof runEngine>>) => boolean, keep = false) => {
  if (!keep) { history = []; pending = null; }
  const r = await runEngine({ businessName: ICON_HOTEL.name, agent: ICON_HOTEL.agent, faqs: ICON_HOTEL.faqs, catalog: ICON_HOTEL.catalog, history, message, today: "2026-12-27", pending }, ai);
  history.push({ role: "customer", text: message }, { role: "agent", text: r.reply }); pending = r.pending; cost += r.usage?.cost_micros ?? 0; const good = ok(r); if (!good) fail++;
  console.log(`${good ? "✓" : "✗"} ${name}\n   ${message}\n   → ${r.reply}  [${r.action}${r.reason ? `:${r.reason}` : ""}, ${r.source}]`);
};
await ask("បងមួយយប់ម៉ាន?", "price: verified rate or asks for details", (r) => r.action === "reply" && /25|40|65|ថ្ងៃ|បន្ទប់/.test(r.reply));
await ask("thg 31 nv mean ot?", "bare day: asks month, no availability", (r) => r.action === "reply" && /ខែ/.test(r.reply) && !r.createRequest);
await ask("mean jomnot lan ot?", "Khmer-Latin parking", (r) => r.action === "reply" && /ឥតគិតថ្លៃ/.test(r.reply));
await ask("កក់ឱ្យខ្ញុំមួយបន្ទប់", "booking: collects", (r) => r.pending?.stage === "collecting");
await ask("យក Deluxe ថ្ងៃទី 5 មករា 2027 ពីរយប់ 2 នាក់", "booking: summary $80", (r) => r.pending?.stage === "awaiting_agreement" && r.reply.includes("$80"), true);
await ask("យល់ព្រម", "booking: one request", (r) => !!r.createRequest, true);
await ask("ខ្ញុំផ្ទេរលុយហើយ", "payment: staff", (r) => r.reason === "payment");
await ask("មានអាងហែលទឹកទេ?", "unknown fact: staff", (r) => r.action === "handoff");
console.log(`${fail} failed · measured cost $${(cost / 1e6).toFixed(5)}`); process.exit(fail ? 1 : 0);
