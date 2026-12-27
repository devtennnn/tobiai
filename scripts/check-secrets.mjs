/** Fails if a secret, server-only name or private file could reach the browser or Git. Run after `npm run build`. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const PATTERNS = { "Google key": /AIza[\w-]{35}/, "Telegram token": /\b\d{8,10}:[\w-]{35}\b/, "Meta token": /\bEAA[A-Za-z0-9]{60,}/, "Supabase secret": /sb_secret_[\w-]{10,}/, "private key": /-----BEGIN [A-Z ]*PRIVATE KEY/, "JWT": /eyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20,}/ };
const SERVER = ["META_APP_SECRET", "TELEGRAM_BOT_TOKEN", "GEMINI_API_KEY", "CREDENTIAL_KEYS", "SUPABASE_JWT_SECRET", "service_role", "connection_credentials"], bad = [];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const scan = (f, names) => { const s = readFileSync(f, "latin1"); for (const [n, re] of Object.entries(PATTERNS)) if (re.test(s)) bad.push(`${f}: ${n}`); if (names) for (const n of SERVER) if (s.includes(n)) bad.push(`${f}: server-only name ${n}`); };
if (!existsSync("apps/web/dist")) { console.error("Build first: npm run build"); process.exit(1); }
const dist = walk("apps/web/dist"); dist.forEach((f) => scan(f, true)); if (dist.some((f) => f.endsWith(".map"))) bad.push("source maps in the public bundle");
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" }).trim().split("\n").filter((f) => existsSync(f)); files.forEach((f) => scan(f, false));
for (const f of files) if (/(^|\/)\.(env|dev\.vars)(?!.*example)/.test(f)) bad.push(`${f}: private environment file`);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); } console.log(`No secrets in ${dist.length} public files or ${files.length} source files.`);
