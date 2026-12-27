import { handleSandbox, SandboxError, type SandboxState } from "@tob/shared";
import { DEFAULT_AGENT } from "@tob/shared";
import { ApiError, type Call } from "./api.ts";
/** In-memory backend for the public demo. Same engine, fictional data, and no fetch() anywhere in this file. */
export function createDemo(changed: () => void): Call {
  const ago = (m: number) => new Date(Date.now() - m * 6e4).toISOString(), user = { userId: "demo-user", members: [{ user_id: "demo-user", role: "owner", display_name: "Demo" }], isDemo: true };
  const s: SandboxState = { workspace: { id: "demo", name: "TOB Studio (Demo)", business_type: "service", timezone: "Asia/Phnom_Penh", phone: null, address: null, email: null, role: "owner", is_demo: true, onboarding: { step: 7, done: true }, retention_days: 365, daily_ai_spend_limit_micros: 1e6 }, agent: structuredClone(DEFAULT_AGENT), faqs: [
    {id:crypto.randomUUID(),question:"មានសេវាអ្វីខ្លះ?",answer:"យើងមានសេវារចនាឡូហ្គោ និងផ្ទាំងផ្សព្វផ្សាយបង។",keywords:["សេវា"],approved:true},
    {id:crypto.randomUUID(),question:"ត្រូវផ្ញើអ្វីខ្លះ?",answer:"សូមផ្ញើឈ្មោះអាជីវកម្ម និងពណ៌ដែលបងចូលចិត្ត។",keywords:["ផ្ញើអ្វី"],approved:true}
  ], products: [], contacts: [], convs: [], orders: [], meta: { id: "meta", seq: 0, num: 100, play: 0 } };
  const chats = [["messenger", "ភ្ញៀវសាកល្បង ក", "មានសេវាអ្វីខ្លះ?"], ["telegram", "ភ្ញៀវសាកល្បង ខ", "ត្រូវផ្ញើអ្វីខ្លះ?"], ["messenger", "ភ្ញៀវសាកល្បង គ", "ខ្ញុំផ្ទេរលុយហើយ"], ["telegram", "ភ្ញៀវសាកល្បង ឃ", "សួស្តីបង"]] as const;
  const ready = (async () => {
    for (const [channel, name, body] of chats) await handleSandbox(s, "POST", "/conversations", { channel, name, body }, user);
    s.convs.forEach((c, i) => { c.id = `demo-${i + 1}`; c.messages[0].created_at = c.last_message_at = ago(3 + i * 20); });
    const at = ago(6), base = { attachments: [], error_code: null }; // one earlier exchange, so the thread shows both sides
    s.convs[0].messages.unshift({ ...base, id: "demo-m1", seq: -2, direction: "in", sender: "customer", status: "received", body: "សួស្តី", created_at: ago(9) }, { ...base, id: "demo-m2", seq: -1, direction: "out", sender: "ai", status: "accepted", body: "សួស្តីបង! អូនឈ្មោះ TOB។ តើបងចង់ឱ្យអូនជួយអ្វីដែរ?", created_at: at });
  })();
  return (async (m, p, b) => {
    await ready;
    try { const r = structuredClone(await handleSandbox(s, m, p, b, user)); if (m !== "GET") changed(); return r; }
    catch (e) { if (e instanceof SandboxError) throw new ApiError(e.code === "beta_unavailable" ? "demo_workspace" : e.code, e.status, e.detail); throw e; }
  }) as Call;
}
