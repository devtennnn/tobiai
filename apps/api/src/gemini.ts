import type { AiProvider, Usage } from "@tob/shared";
import { rulesProvider } from "@tob/shared";
import type { Env } from "./env.ts";

export const DEFAULT_MODEL = "gemini-3.1-flash-lite"; // see docs/providers.md
const schema = {
  type: "object", required: ["intent", "reply", "used_fact_ids", "needs_staff"],
  properties: {
    intent: { type: "string", enum: ["greeting", "question", "price", "order", "booking", "payment", "complaint", "negotiation", "confirmation_request", "human", "other"] },
    reply: { type: "string" }, used_fact_ids: { type: "array", items: { type: "string" } }, needs_staff: { type: "boolean" }, staff_reason: { type: ["string", "null"] },
    request: { type: ["object", "null"], required: ["kind"], properties: {
      kind: { type: "string", enum: ["order", "booking"] }, product_id: { type: ["string", "null"] }, quantity: { type: ["integer", "null"] },
      check_in: { type: ["string", "null"] }, check_out: { type: ["string", "null"] }, party_size: { type: ["integer", "null"] }, preferences: { type: ["string", "null"] } } },
  },
};
interface GeminiResponse { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } }

export async function geminiCall(env: Env, f: typeof fetch, system: string, contents: { role: "user" | "model"; parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] }[], structured: boolean): Promise<{ text: string; usage: Usage }> {
  const model = env.GEMINI_MODEL || DEFAULT_MODEL, started = Date.now();
  const call = () => f(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { temperature: 0.2, maxOutputTokens: 1500, ...(structured ? { responseMimeType: "application/json", responseJsonSchema: schema } : {}) } }),
  });
  let res = await call();
  if ([429, 500, 503].includes(res.status)) { await new Promise((r) => setTimeout(r, 1200)); res = await call(); } // generating text again is harmless
  if (!res.ok) { // the reason, never the prompt or key
    const why = ((await res.json().catch(() => null)) as { error?: { status?: string; message?: string } } | null)?.error;
    console.warn(JSON.stringify({ event: "gemini_refused", http: res.status, status: why?.status ?? null, location_blocked: /location is not supported/i.test(why?.message ?? "") }));
    throw new Error(`gemini_http_${res.status}`);
  }
  const data = (await res.json()) as GeminiResponse;
  const input = data.usageMetadata?.promptTokenCount ?? 0, output = (data.usageMetadata?.candidatesTokenCount ?? 0) + (data.usageMetadata?.thoughtsTokenCount ?? 0);
  // USD per million tokens equals micro-USD per token.
  const cost = Math.ceil(input * Number(env.GEMINI_INPUT_USD_PER_M ?? "0.25") + output * Number(env.GEMINI_OUTPUT_USD_PER_M ?? "1.50"));
  return { text: data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "", usage: { input_tokens: input, output_tokens: output, latency_ms: Date.now() - started, cost_micros: cost, model } };
}
export function providerFor(env: Env, f: typeof fetch): AiProvider | null {
  if (!env.GEMINI_API_KEY) return env.APP_ENV === "local" ? rulesProvider : null;
  return {
    name: env.GEMINI_MODEL || DEFAULT_MODEL,
    async generate({ system, turns }) {
      // Gemini expects alternating roles that start with the user.
      const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [];
      for (const t of turns) {
        const role = t.role === "customer" ? "user" as const : "model" as const, last = contents.at(-1);
        if (!last && role === "model") continue;
        if (last?.role === role) last.parts.push({ text: t.text }); else contents.push({ role, parts: [{ text: t.text }] });
      }
      const { text, usage } = await geminiCall(env, f, system, contents, true);
      let output: unknown = null; try { output = JSON.parse(text); } catch { /* rejected by the schema check */ }
      return { output, usage };
    },
  };
}
