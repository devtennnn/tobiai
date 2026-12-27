import { handleSandbox, SandboxError, type SandboxState } from "@tob/shared";
import { ICON_HOTEL } from "@tob/shared/fixtures";
import { ApiError, type Call } from "./api.ts";
/** In-memory backend for the public demo. Same engine, fictional data, and no fetch() anywhere in this file. */
export function createDemo(changed: () => void): Call {
  const ago = (m: number) => new Date(Date.now() - m * 6e4).toISOString(), user = { userId: "demo-user", members: [{ user_id: "demo-user", role: "owner", display_name: "Demo" }], isDemo: true };
  const s: SandboxState = { workspace: { id: "demo", name: ICON_HOTEL.name, business_type: "hotel", timezone: "Asia/Phnom_Penh", phone: null, address: null, email: null, role: "owner", is_demo: true, onboarding: { step: 7, done: true }, retention_days: 365, daily_ai_spend_limit_micros: 1e6 }, agent: structuredClone(ICON_HOTEL.agent), faqs: ICON_HOTEL.faqs.map((f) => ({ ...f, approved: true })), products: ICON_HOTEL.catalog.map((p) => ({ ...p, active: true, stock: null })), contacts: [], convs: [], orders: [], meta: { id: "meta", seq: 0, num: 100, play: 0 } };
  const chats = [["messenger", "ភ្ញៀវសាកល្បង ក", "មានចំណតឡានទេ?"], ["telegram", "ភ្ញៀវសាកល្បង ខ", "បងមួយយប់ម៉ាន?"], ["messenger", "ភ្ញៀវសាកល្បង គ", "ខ្ញុំផ្ទេរលុយហើយ"], ["telegram", "ភ្ញៀវសាកល្បង ឃ", "thg 31 nv mean ot?"]] as const;
  const ready = (async () => {
    for (const [channel, name, body] of chats) await handleSandbox(s, "POST", "/conversations", { channel, name, body }, user);
    s.convs.forEach((c, i) => { c.id = `demo-${i + 1}`; c.messages[0].created_at = c.last_message_at = ago(3 + i * 20); });
    const at = ago(6), base = { attachments: [], error_code: null }; // one earlier exchange, so the thread shows both sides
    s.convs[0].messages.unshift({ ...base, id: "demo-m1", seq: -2, direction: "in", sender: "customer", status: "received", body: "សួស្តី", created_at: ago(9) }, { ...base, id: "demo-m2", seq: -1, direction: "out", sender: "ai", status: "accepted", body: "សួស្តីបង! អូនឈ្មោះ ដារា។ តើបងចង់ឱ្យអូនជួយអ្វីដែរ?", created_at: at });
  })();
  return (async (m, p, b) => {
    await ready;
    try { const r = structuredClone(await handleSandbox(s, m, p, b, user)); if (m !== "GET") changed(); return r; }
    catch (e) { if (e instanceof SandboxError) throw new ApiError(e.code === "beta_unavailable" ? "demo_workspace" : e.code, e.status, e.detail); throw e; }
  }) as Call;
}
