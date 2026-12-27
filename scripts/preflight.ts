/** Blocks remote actions on anything that is not an allowlisted TOB AI resource. Usage: npm run preflight -- staging */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
export type Allow = Record<"worker" | "origin" | "supabase_ref" | "hyperdrive_id" | "queue" | "r2_bucket" | "meta_app_id" | "telegram_bot_id" | "cloudflare_account_id", string>;
export function compare(allow: Allow, actual: Partial<Allow>, other: Allow): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(actual) as [keyof Allow, string][]) {
    if (!allow[k]) out.push(`${k}: not filled in tob-resources.json`); else if (v !== allow[k]) out.push(`${k}: target "${v}" is not the allowlisted "${allow[k]}"`);
    if (v && k !== "cloudflare_account_id" && other[k] === v) out.push(`${k}: shared between staging and production`);
  }
  return out;
}
export function load(env: string) {
  if (env !== "staging" && env !== "production") throw new Error("Usage: npm run preflight -- staging|production");
  const all = JSON.parse(readFileSync("tob-resources.json", "utf8")), cfg = JSON.parse(readFileSync("apps/api/wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "")).env[env];
  const actual: Partial<Allow> = { worker: cfg.name, origin: cfg.vars.APP_ORIGIN, supabase_ref: new URL(cfg.vars.SUPABASE_URL).hostname.split(".")[0]!, hyperdrive_id: cfg.hyperdrive[0].id, queue: cfg.queues.producers[0].queue, r2_bucket: cfg.r2_buckets[0].bucket_name };
  if (process.env.CLOUDFLARE_ACCOUNT_ID) actual.cloudflare_account_id = process.env.CLOUDFLARE_ACCOUNT_ID;
  const m = process.env.DATABASE_URL?.match(/postgres(?:\.|:\/\/[^@]*@db\.)([a-z0-9]{20})/); if (process.env.DATABASE_URL) actual.supabase_ref = m?.[1] ?? "unrecognised-database";
  return { allow: all[env] as Allow, other: all[env === "staging" ? "production" : "staging"] as Allow, actual, remote: all.git_remote as string, outbound: cfg.vars.OUTBOUND_MODE as string };
}
export function preflight(env: string, extra: Partial<Allow> = {}) {
  const { allow, other, actual, remote, outbound } = load(env), problems = compare(allow, { ...actual, ...extra }, other);
  if (JSON.parse(readFileSync("package.json", "utf8")).name !== "tob-ai") problems.push("package name is not tob-ai");
  if (!execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).replace(/\.git\s*$|\s*$/, "").endsWith(remote)) problems.push("git remote is not the TOB AI repository");
  if (outbound === "live" && process.env.TOB_CONFIRM_LIVE !== "yes") problems.push("OUTBOUND_MODE is live: the owner must set TOB_CONFIRM_LIVE=yes");
  if (problems.length) { console.error(`BLOCKED (${env}):\n${problems.map((p) => `  - ${p}`).join("\n")}`); process.exit(1); }
  console.log(`Preflight passed: ${env} targets are allowlisted TOB AI resources.`);
}
if (process.argv[1]?.endsWith("preflight.ts")) preflight(process.argv[2] ?? "");
