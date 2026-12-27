const KHMER_DIGITS = "០១២៣៤៥៦៧៨៩";
export function normalize(s: string): string {
  return s.normalize("NFC").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/[០-៩]/g, (d) => String(KHMER_DIGITS.indexOf(d))).toLowerCase().replace(/\s+/g, " ").trim();
}
export const isKhmer = (s: string) => /[\u1780-\u17ff]/.test(s);

/** Common Khmer-Latin spellings mapped to Khmer so search and rules see one form. */
const LATIN: [RegExp, string][] = [
  // Longer phrases first: a later rule must not consume part of them.
  [/\b(pte|phte|pter|phter|ver|wer|vay|bong?ve|bonve) ?(luy|loy|loi|lui|prak)\b/g, "ផ្ទេរលុយ"], [/\b(bong|bang|bung) (luy|loy|loi|lui|prak) (hz|hx|hery|haey|hery|ruoch|rouch|huy)\b/g, "បង់លុយហើយ"], [/\b(hz|hx|hery|haey|heuy|huy)\b/g, "ហើយ"],
  [/\b(joh|jos|chos|choh) ?(tlai|thlai|tlay|thlay)\b/g, "ចុះថ្លៃ"], [/\b(ni?yeay|niyey|niyay|nyeay) (jea ?muoy|jmuy|jea ?muy|cheamuoy) (bok+olik|buk+alik|bokalik)\b/g, "និយាយជាមួយបុគ្គលិក"],
  [/\b(chomnot|jomnot|chamnot|chomnort|jomnort)( ?(lan|larn|laan))?\b/g, "ចំណតឡាន"], [/\b(parking|car park)\b/g, "ចំណតឡាន"],
  [/\b(man|ponman|bonman|ponmaan|bonmaan)\b/g, "ប៉ុន្មាន"], [/\b(tlai|thlai|tlay|thlay)\b/g, "តម្លៃ"],
  [/\b(bontub|bontob|bantup|bantob|bontup)\b/g, "បន្ទប់"], [/\b(kok|kork)\b/g, "កក់"], [/\b(thg|thngai|tngai|tgnai)\b/g, "ថ្ងៃ"],
  [/\b(yub|yob|yup)\b/g, "យប់"], [/\b(nv|nov|nw)\b/g, "នៅ"], [/\b(mean|mien|mian)\b/g, "មាន"], [/\b(ot|ort|te)\b\??/g, "ទេ"],
  [/\b(luy|loy|loi)\b/g, "លុយ"], [/\b(ah?kun|orkun|arkun)\b/g, "អរគុណ"], [/\b(jol|chol)\b/g, "ចូល"],
];
export function expandKhmerLatin(s: string): string {
  let out = normalize(s);
  if (!/[a-z]/.test(out)) return out;
  for (const [re, km] of LATIN) out = out.replace(re, km);
  return out;
}
/** Khmer typed in Latin letters. English function words win, because "mean", "man" or "parking" occur in both. */
export function isKhmerLatin(s: string): boolean {
  const n = normalize(s); if (isKhmer(n) || /\b(the|is|are|do|does|what|when|where|how|can|you|have|we|my|please|for|and|with|there|hi|hello)\b/.test(n)) return false;
  // Everyday words that need no translation but show which language this is.
  if (/\b(bong|oun|knhom|khnhom|khnom|nhom|sou?rsdey|sousdey|susdey|suosdey|jong|chong|niyeay|som|som ?tos|arkoun|orkun|akun|jea ?muoy|jmuy|bat|baat|jas|chas|nak|ey|avey|yang ?na|pel ?na|eang|laor|tver|jg|ng)\b/.test(n)) return true;
  return isKhmer(expandKhmerLatin(n.replace(/\b(parking|car park)\b/g, "")));
}
export function grams(s: string): Set<string> {
  const out = new Set<string>();
  for (const part of s.split(/[^\p{L}\p{M}\p{N}]+/u)) {
    if (!part) continue;
    if (isKhmer(part)) for (let i = 0; i + 3 <= Math.max(3, part.length); i++) out.add(part.slice(i, i + 3));
    else if (part.length > 1) out.add(part);
  }
  return out;
}
/** 0..1 similarity. Structured search only; no embeddings. */
export function similarity(query: string, text: string, keywords: string[] = []): number {
  const q = expandKhmerLatin(query), t = expandKhmerLatin(text);
  const hit = keywords.some((k) => { const n = expandKhmerLatin(k); return n.length > 1 && (isKhmer(n) ? q.includes(n) : new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`, "u").test(q)); });
  const a = grams(q), b = grams(t);
  if (!a.size || !b.size) return hit ? 0.9 : 0;
  let common = 0; for (const g of a) if (b.has(g)) common++;
  const dice = (2 * common) / (a.size + b.size);
  return Math.min(1, dice + (hit ? 0.7 : 0));
}

const MONTHS: [RegExp, number][] = [
  [/មករា|\bjan/, 1], [/កុម្ភៈ|កុម្ភះ|\bfeb/, 2], [/មីនា|\bmar(ch)?\b/, 3], [/មេសា|\bapr/, 4], [/ឧសភា|\bmay\b/, 5], [/មិថុនា|\bjune?\b/, 6],
  [/កក្កដា|\bjuly?\b/, 7], [/សីហា|\baug/, 8], [/កញ្ញា|\bsep/, 9], [/តុលា|\boct/, 10], [/វិច្ឆិកា|\bnov(ember)?\b/, 11], [/ធ្នូ|\bdec/, 12],
];
const iso = (y: number, m: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const nightsBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

export interface ParsedDates { dates: string[]; bareDay: number | null; nights: number | null; party: number | null; explicit: boolean }
/** Reads only dates the customer actually stated. A day without a month is reported as bareDay, never guessed. */
export function parseDates(raw: string, today: string): ParsedDates {
  const s = expandKhmerLatin(raw); const dates: string[] = [];
  const [ty, tm] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const nextFor = (m: number, d: number) => { const a = iso(ty, m, d); return a && a >= today ? a : iso(ty + 1, m, d); };
  for (const m of s.matchAll(/(\d{4})-(\d{1,2})-(\d{1,2})/g)) { const v = iso(+m[1]!, +m[2]!, +m[3]!); if (v) dates.push(v); }
  let rest = s.replace(/\d{4}-\d{1,2}-\d{1,2}/g, " ");
  rest = rest.replace(/(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?/g, (_, d, m, y) => { const v = y ? iso(y.length === 2 ? 2000 + +y : +y, +m, +d) : nextFor(+m, +d); if (v) dates.push(v); return " "; });
  const month = MONTHS.find(([re]) => re.test(normalize(raw)))?.[1];
  const WORDS: Record<string, number> = { ពីរ: 2, បី: 3, បួន: 4, ប្រាំពីរ: 7, ប្រាំមួយ: 6, ប្រាំ: 5, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
  rest = rest.replace(/(ប្រាំពីរ|ប្រាំមួយ|ប្រាំ|ពីរ|បី|បួន|\b(?:two|three|four|five|six|seven)\b) ?(?=យប់|នាក់|nights?|people|guests?)/g, (_, w) => `${WORDS[w]} `);
  const nightsM = rest.match(/(\d{1,2}) ?(យប់|nights?)/); const nights = nightsM ? +nightsM[1]! : /(មួយ|\bone|\ba) ?(យប់|night)/.test(rest) ? 1 : null;
  const partyM = rest.match(/(\d{1,3}) ?(នាក់|អ្នក|people|persons?|pax|guests?|adults?|neak)/); const party = partyM ? +partyM[1]! : null;
  rest = rest.replace(/\d{1,3} ?(យប់|nights?|នាក់|អ្នក|people|persons?|pax|guests?|adults?|neak)/g, " ").replace(/\b20\d{2}\b/g, " ");
  let bareDay: number | null = null;
  if (month) {
    for (const m of rest.matchAll(/(?<!\d)(\d{1,2})(?!\d)/g)) { const v = nextFor(month, +m[1]!); if (v) dates.push(v); }
  } else {
    const thisMonth = /ខែនេះ|this month/.test(s), nextMonth = /ខែក្រោយ|next month/.test(s);
    const dm = rest.match(/(?:ថ្ងៃទី|ថ្ងៃ|ទី|\bon|\bday|\bthe) ?(\d{1,2})(?!\d)/);
    if (dm && +dm[1]! >= 1 && +dm[1]! <= 31) {
      if (thisMonth || nextMonth) { const v = iso(nextMonth && tm === 12 ? ty + 1 : ty, nextMonth ? (tm % 12) + 1 : tm, +dm[1]!); if (v) dates.push(v); else bareDay = +dm[1]!; }
      else bareDay = +dm[1]!;
    }
  }
  if (/ខានស្អែក|day after tomorrow/.test(s)) dates.push(addDays(today, 2));
  else if (/ស្អែក|tomorrow|\bsaek\b|\bsaaek\b/.test(s)) dates.push(addDays(today, 1));
  if (/ថ្ងៃនេះ|យប់នេះ|\btoday\b|\btonight\b/.test(s)) dates.push(today);
  return { dates: [...new Set(dates)].sort(), bareDay, nights, party, explicit: dates.length > 0 };
}
