/** Seeds ONE clearly marked demo workspace (fictional ICON HOTEL) into a LOCAL database. */
import { ICON_HOTEL } from "@tob/shared/fixtures";
import { connect } from "../apps/api/src/db.ts";
import type { Env } from "../apps/api/src/env.ts";
import { hashPassword } from "./local-auth.ts";
const url = process.env.DATABASE_URL ?? `postgres://tob:tob_local_only@127.0.0.1:${process.env.PGPORT ?? 54329}/tob_local`;
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("Refusing to seed a non-local database");
const sql = connect({ DATABASE_URL: url } as Env), email = "demo@tob.local", password = "demo-local-only";
await sql.begin(async (tx) => {
  if ((await tx`select 1 from auth.users where email = ${email}`)[0]) { console.log("already seeded"); return; }
  const [u] = await tx`insert into auth.users(email, encrypted_password, email_confirmed_at) values (${email}, ${hashPassword(password)}, now()) returning id`;
  const [w] = await tx`insert into workspaces(name, business_type, is_demo, onboarding) values (${ICON_HOTEL.name}, 'hotel', true, '{"step":7,"done":true}') returning id`, ws = w!.id, a = ICON_HOTEL.agent;
  await tx`insert into memberships values (${ws}, ${u!.id}, 'owner')`; await tx`insert into subscriptions(workspace_id, plan_code, status, period_end) values (${ws}, 'sales_agent', 'active', now() + interval '1 year')`;
  await tx`insert into agent_settings(workspace_id, agent_name, fallback, business_facts) values (${ws}, ${a.agent_name}, ${a.fallback}, ${tx.json(a.business_facts)})`;
  for (const f of ICON_HOTEL.faqs) await tx`insert into faqs(workspace_id, question, answer, keywords, approved) values (${ws}, ${f.question}, ${f.answer}, ${f.keywords}, true)`;
  for (const p of ICON_HOTEL.catalog) await tx`insert into products(workspace_id, kind, name, description, aliases, price_minor, currency, capacity) values (${ws}, ${p.kind}, ${p.name}, ${p.description}, ${p.aliases}, ${p.price_minor}, ${p.currency}, ${p.capacity})`;
  for (const [provider, name, text] of [["messenger", "ភ្ញៀវសាកល្បង ក", "មានចំណតឡានទេ?"], ["telegram", "ភ្ញៀវសាកល្បង ខ", "ខ្ញុំផ្ទេរលុយហើយ"]] as const) {
    const [c] = await tx`insert into channel_connections(workspace_id, provider, app_id, external_id, display_name) values (${ws}, ${provider}, 'demo', ${`demo-${provider}`}, ${`Demo ${provider}`}) returning id`, [ct] = await tx`insert into contacts(workspace_id, name) values (${ws}, ${name}) returning id`;
    await tx`insert into contact_identities(workspace_id, contact_id, connection_id, provider, external_user_id) values (${ws}, ${ct!.id}, ${c!.id}, ${provider}, 'demo')`;
    const [v] = await tx`insert into conversations(workspace_id, connection_id, contact_id, provider, external_chat_id, last_message_preview, last_inbound_at, unread_count, needs_staff) values (${ws}, ${c!.id}, ${ct!.id}, ${provider}, 'demo', ${text}, now(), 1, true) returning id`;
    await tx`insert into messages(workspace_id, conversation_id, direction, sender, body, status) values (${ws}, ${v!.id}, 'in', 'customer', ${text}, 'received')`;
  }
  console.log(`Demo login (local only): ${email} / ${password}`);
});
await sql.end();
