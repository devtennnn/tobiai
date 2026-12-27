import type { Sql } from "postgres";
import type { AiProvider } from "@tob/shared";

export interface Env {
  APP_ENV: "local" | "staging" | "production";
  APP_ORIGIN: string; // e.g. https://app.example.com, the only allowed browser origin
  SUPABASE_URL: string;
  SUPABASE_JWT_SECRET?: string; // local emulator only
  HYPERDRIVE?: Hyperdrive;
  DATABASE_URL?: string; // local only
  JOBS?: Queue<{ nudge: true }>;
  MEDIA?: R2Bucket;
  ASSETS?: Fetcher;
  CREDENTIAL_KEYS: string; // {"1":"<base64 32 bytes>"}; highest number encrypts, all decrypt
  MEDIA_SIGNING_KEY?: string;
  META_APP_ID?: string; META_APP_SECRET?: string; META_VERIFY_TOKEN?: string; META_CONFIG_ID?: string; META_GRAPH_VERSION?: string;
  TELEGRAM_BOT_TOKEN?: string; TELEGRAM_BOT_USERNAME?: string; TELEGRAM_WEBHOOK_SECRET?: string;
  GEMINI_API_KEY?: string; GEMINI_MODEL?: string; GEMINI_INPUT_USD_PER_M?: string; GEMINI_OUTPUT_USD_PER_M?: string;
  OUTBOUND_MODE?: string; // off (default) | allowlist | live
  OUTBOUND_ALLOWLIST?: string; // comma separated provider chat ids of consenting testers
  PLATFORM_ADMIN_USER_IDS?: string;
  ALERT_WEBHOOK_URL?: string;
}
/** Everything request-scoped. Passed explicitly; nothing request-specific is module level. */
export interface Ctx {
  env: Env; sql: Sql; fetch: typeof fetch; ai: AiProvider | null;
  nudge: () => Promise<void>; // wakes the queue consumer; the outbox table remains the source of truth
}
export type Log = Record<string, string | number | boolean | null | undefined>;
/** Structured logs. Callers pass ids and codes only: never bodies, names, phones or tokens. */
export const log = (level: "info" | "warn" | "error", event: string, data: Log = {}) => console[level](JSON.stringify({ level, event, ...data }));

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 502 | 503, public code: string, message?: string) { super(message ?? code); }
}
