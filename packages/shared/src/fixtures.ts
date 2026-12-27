import type { CatalogItem, Faq } from "./engine.ts";
import type { AgentSettings } from "./schemas.ts";
/** Fictional ICON HOTEL. Demo and tests only; never copied into a live workspace. */
export const ICON_HOTEL = {
  name: "ICON HOTEL (Demo)",
  agent: {
    agent_name: "ដារា", language: "auto", tone: "friendly", customer_term: "បង", self_term: "អូន", mode: "copilot", reply_length: "short", hours: { always: true },
    fallback: "អូនសុំផ្ទៀងផ្ទាត់ជាមួយបុគ្គលិកសិន រួចនឹងឆ្លើយបងវិញណា៎។",
    business_facts: [{ label: "អាសយដ្ឋាន / Address", value: "ផ្លូវគំរូ 100 រាជធានីភ្នំពេញ (អាសយដ្ឋានសាកល្បង)" }],
  } satisfies AgentSettings as AgentSettings,
  faqs: [
    { id: "00000000-0000-4000-8000-0000000000f1", question: "មានចំណតឡានទេ?", answer: "មានចំណតឡានឥតគិតថ្លៃសម្រាប់ភ្ញៀវស្នាក់នៅបង។", keywords: ["ចំណតឡាន", "ចំណត", "parking"] },
    { id: "00000000-0000-4000-8000-0000000000f2", question: "ម៉ោងចូល និងចេញបន្ទប់ម៉ោងប៉ុន្មាន?", answer: "ចូលបន្ទប់ចាប់ពីម៉ោង 2 រសៀល ហើយចេញមុនម៉ោង 12 ថ្ងៃត្រង់បង។", keywords: ["ម៉ោងចូល", "ម៉ោងចេញ", "check-in time", "check out time", "checkout time"] },
    { id: "00000000-0000-4000-8000-0000000000f3", question: "មានអាហារពេលព្រឹកទេ?", answer: "តម្លៃបន្ទប់រួមបញ្ចូលអាហារពេលព្រឹកសម្រាប់ 2 នាក់បង។", keywords: ["អាហារពេលព្រឹក", "breakfast"] },
    { id: "00000000-0000-4000-8000-0000000000f4", question: "មាន WiFi ទេ?", answer: "មាន WiFi ឥតគិតថ្លៃគ្រប់បន្ទប់បង។", keywords: ["wifi", "wi-fi", "វ៉ាយហ្វាយ"] },
  ] satisfies Faq[] as Faq[],
  catalog: [
    { id: "00000000-0000-4000-8000-0000000000a1", kind: "room", name: "Standard", description: "គ្រែធំ 1", aliases: ["ស្តង់ដារ", "ធម្មតា"], price_minor: 2500, currency: "USD", valid_from: null, valid_to: null, capacity: 2 },
    { id: "00000000-0000-4000-8000-0000000000a2", kind: "room", name: "Deluxe", description: "គ្រែធំ 1 មានយ៉រ", aliases: ["ឌីឡាក់"], price_minor: 4000, currency: "USD", valid_from: null, valid_to: null, capacity: 2 },
    { id: "00000000-0000-4000-8000-0000000000a3", kind: "room", name: "Family", description: "គ្រែធំ 2", aliases: ["គ្រួសារ"], price_minor: 6500, currency: "USD", valid_from: null, valid_to: null, capacity: 4 },
  ] satisfies CatalogItem[] as CatalogItem[],
};
