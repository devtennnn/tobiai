import type { AiProvider, GenerateArgs, RequestSlots } from "./engine.ts";
import { replyInKhmer } from "./engine.ts";
import { formatMoney } from "./money.ts";
import type { ModelOutput } from "./schemas.ts";
import { addDays, expandKhmerLatin, normalize, parseDates, similarity } from "./text.ts";

/** Deterministic, offline provider. Used by the public demo and automated tests. It is not an AI model and is labelled as such in the UI. */
export const rulesProvider: AiProvider = {
  name: "demo-rules",
  async generate({ facts, input }: GenerateArgs) {
    const s = expandKhmerLatin(input.message), km = replyInKhmer(input), c = input.agent.customer_term, me = input.agent.self_term;
    const usage = { input_tokens: 0, output_tokens: 0, latency_ms: 0, cost_micros: 0, model: "demo-rules" };
    const done = (o: Partial<ModelOutput>) => ({ usage, output: { intent: "other", reply: "", used_fact_ids: [], needs_staff: false, ...o } });
    const rooms = input.catalog.filter((i) => i.kind === "room"), d = parseDates(input.message, input.today);
    const named = input.catalog.map((i) => ({ i, sc: Math.max(...[i.name, ...i.aliases].map((n) => { const e = normalize(n); return s.includes(e) || normalize(input.message).includes(e) ? 1 : similarity(input.message, n) * 0.6; })) })).filter((x) => x.sc >= 0.5).sort((a, b) => b.sc - a.sc)[0]?.i;
    const slots = (): RequestSlots => {
      const kind = named ? (named.kind === "room" ? "booking" : "order") : input.pending?.kind ?? (rooms.length ? "booking" : "order");
      const check_in = d.dates[0] ?? null, base = check_in ?? input.pending?.check_in;
      const party = d.party ?? (kind === "booking" && /^\d{1,2}$/.test(s) ? Number(s) : null);
      const qty = kind === "order" ? Number(s.match(/(?:x ?)?(\d{1,3})/)?.[1] ?? 0) || (/មួយ|\bone\b|\ba\b/.test(s) ? 1 : null) : null;
      return { kind, product_id: named ? `item:${named.id}` : null, quantity: qty, party_size: party, check_in: input.pending?.check_in && d.dates.length === 1 && d.dates[0]! > input.pending.check_in ? null : check_in,
        check_out: d.dates[1] ?? (d.nights && base ? addDays(base, d.nights) : input.pending?.check_in && d.dates.length === 1 && d.dates[0]! > input.pending.check_in ? d.dates[0]! : null) };
    };
    const booking = /កក់|\bbook|reserve|ជាវ|\border\b|ទិញ|buy/.test(s);
    if (booking || (input.pending && (named || d.explicit || d.nights || d.party || /^\d{1,2}$/.test(s)))) return done({ intent: rooms.length ? "booking" : "order", request: slots() as ModelOutput["request"] });
    const faq = facts.filter((f) => f.answer).sort((a, b) => b.score - a.score)[0];
    if (faq && faq.score >= 0.6) return done({ intent: "question", reply: faq.answer!, used_fact_ids: [faq.id] });
    if (d.bareDay || (d.explicit && /មាន|នៅ|have|free|avail/.test(s))) return done({ intent: "booking", reply: km
      ? d.explicit ? `${me}មិនអាចបញ្ជាក់បន្ទប់ភ្លាមៗបានទេ។ សូម${c}ប្រាប់ប្រភេទបន្ទប់ ចំនួនយប់ និងចំនួនភ្ញៀវ ដើម្បីឱ្យបុគ្គលិកពិនិត្យជូន?` : `ថ្ងៃទី ${d.bareDay} ខែណា ឆ្នាំណាដែរ${c}? សូមប្រាប់ចំនួនយប់ និងចំនួនភ្ញៀវផង ${me}នឹងឱ្យបុគ្គលិកពិនិត្យជូន។`
      : d.explicit ? "I can't confirm that right away. Which room type, how many nights and how many guests, so staff can check?" : `Day ${d.bareDay} of which month and year? Please also tell me the number of nights and guests so staff can check.` });
    if (/ប៉ុន្មាន|ម៉ាន|តម្លៃ|ថ្លៃ|price|how much|\brate|cost/.test(s)) {
      const night = /យប់|night|បន្ទប់|room/.test(s);
      const pool = (named ? [named] : input.catalog.filter((i) => !night || i.kind === "room")).filter((i) => (!i.valid_from && !i.valid_to) || (d.dates[0] && (!i.valid_from || i.valid_from <= d.dates[0]) && (!i.valid_to || i.valid_to >= d.dates[0]))).slice(0, 4);
      if (!pool.length) return done({ intent: "price", needs_staff: true });
      const list = pool.map((i) => `${i.name} ${formatMoney(i.price_minor, i.currency)}${i.kind === "room" ? (km ? "/យប់" : "/night") : ""}`).join(", ");
      const isRoom = pool[0]!.kind === "room";
      return done({ intent: "price", used_fact_ids: pool.map((i) => `item:${i.id}`), reply: km ? `${list}។${isRoom ? ` តើ${c}ចង់ស្នាក់ថ្ងៃខែណា${named ? "" : " និងយកប្រភេទបន្ទប់មួយណា"}ដែរ?` : ""}` : `${list}.${isRoom ? ` Which dates${named ? "" : " and room type"} would you like?` : ""}` });
    }
    if (/^(សួស្តី|សួស្ដី|ជំរាបសួរ|ជម្រាបសួរ|hello|hi|hey|susdey|sousdey|bong|បង)[\s!.,។]*(បង|អូន|bong)?[\s!.។]*$/.test(s)) return done({ intent: "greeting", reply: km ? `សួស្តី${c}! ${me}ឈ្មោះ ${input.agent.agent_name}។ តើ${c}ចង់ឱ្យ${me}ជួយអ្វីដែរ?` : `Hello! I'm ${input.agent.agent_name}. How can I help you?` });
    if (/អរគុណ|thank/.test(s)) return done({ intent: "greeting", reply: km ? `អរគុណ${c}ផងដែរ!` : "You're welcome!" });
    return done({ needs_staff: true });
  },
};
