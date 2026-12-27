/** Moves a beta workspace's knowledge from D1 into the Postgres/Supabase schema. Simulated chats and orders are test data and stay behind.
 *  Export: cd apps/beta && npx wrangler d1 execute DB --remote --json --command "SELECT workspace_id, kind, id, data FROM entities WHERE kind IN ('workspace','agent','faq','product','contact')" > beta-export.json
 *  Import: DATABASE_URL=... npx tsx scripts/import-beta.ts beta-export.json BETA_WORKSPACE_ID TARGET_WORKSPACE_ID */
import { readFileSync } from "node:fs";
import type { Sql } from "postgres";
import { AgentSettings, ContactInput, FaqInput, ProductInput } from "@tob/shared";
import { connect } from "../apps/api/src/db.ts";
import type { Env } from "../apps/api/src/env.ts";
export interface BetaRow { workspace_id: string; kind: string; id: string; data: string }
/** Every row is validated again. The target must be an empty, non-demo workspace, so a second run cannot duplicate anything. */
export async function importBeta(sql: Sql, rows: BetaRow[], from: string, to: string) {
  const of = (k: string) => rows.filter((r) => r.workspace_id === from && r.kind === k).map((r) => ({ id: r.id, d: JSON.parse(r.data) })), agent = of("agent")[0]; if (!agent) throw new Error("beta workspace not found in the export");
  return sql.begin(async (tx) => {
    const [w] = await tx`select is_demo from workspaces where id = ${to} for update`; if (!w || w.is_demo) throw new Error("target workspace not found");
    const [n] = await tx<{ n: number }[]>`select (select count(*) from faqs where workspace_id = ${to})::int + (select count(*) from products where workspace_id = ${to})::int n`; if (n!.n) throw new Error("target workspace is not empty");
    const a = AgentSettings.parse(agent.d); // mode is reset: automation must be switched on deliberately with real channels
    await tx`update agent_settings set agent_name=${a.agent_name}, language=${a.language}, tone=${a.tone}, customer_term=${a.customer_term}, self_term=${a.self_term}, mode='copilot', reply_length=${a.reply_length}, hours=${tx.json(a.hours as never)}, fallback=${a.fallback}, business_facts=${tx.json(a.business_facts as never)} where workspace_id=${to}`;
    const f = of("faq"), p = of("product"), c = of("contact");
    for (const x of f) { const v = FaqInput.parse(x.d); await tx`insert into faqs(id, workspace_id, question, answer, keywords, approved) values (${x.id}, ${to}, ${v.question}, ${v.answer}, ${v.keywords}, ${v.approved})`; }
    for (const x of p) { const v = ProductInput.parse(x.d); await tx`insert into products(id, workspace_id, kind, name, description, aliases, price_minor, currency, valid_from, valid_to, capacity, stock, active) values (${x.id}, ${to}, ${v.kind}, ${v.name}, ${v.description}, ${v.aliases}, ${v.price_minor}, ${v.currency}, ${v.valid_from ?? null}, ${v.valid_to ?? null}, ${v.capacity ?? null}, ${v.stock ?? null}, ${v.active})`; }
    for (const x of c) { const v = ContactInput.parse(x.d); await tx`insert into contacts(id, workspace_id, name, phone, email, preferences, tags) values (${x.id}, ${to}, ${v.name}, ${v.phone}, ${v.email}, ${v.preferences}, ${v.tags})`; }
    return { faqs: f.length, products: p.length, contacts: c.length };
  });
}
if (process.argv[1]?.endsWith("import-beta.ts")) {
  const [file, from, to] = process.argv.slice(2); if (!file || !from || !to || !process.env.DATABASE_URL) throw new Error("Usage: DATABASE_URL=... npx tsx scripts/import-beta.ts export.json BETA_WORKSPACE_ID TARGET_WORKSPACE_ID");
  const raw = JSON.parse(readFileSync(file, "utf8")) as { results: BetaRow[] }[], sql = connect({ DATABASE_URL: process.env.DATABASE_URL } as Env, 1); try { console.log(await importBeta(sql, raw[0]!.results, from, to)); } finally { await sql.end(); }
}
