/** Registers the TOB AI webhook safely. Usage: npx tsx scripts/telegram-webhook.ts staging [--apply]
 *  The token and secret are read from hidden prompts and are never printed or stored. */
import { createInterface } from "node:readline";
import { TELEGRAM_UPDATES } from "../apps/api/src/channels/telegram.ts";
import { load, preflight } from "./preflight.ts";
const hidden = (q: string) => new Promise<string>((ok) => { const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true }) as any; process.stdout.write(q); rl._writeToOutput = () => {}; rl.question("", (v: string) => { rl.close(); process.stdout.write("\n"); ok(v.trim()); }); });
const env = process.argv[2] ?? "", token = await hidden("Telegram bot token: ");
if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error("That does not look like a bot token");
preflight(env, { telegram_bot_id: token.split(":")[0]! });
const call = async (m: string, b: object = {}) => { const r = await fetch(`https://api.telegram.org/bot${token}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).catch(() => { throw new Error("Could not reach Telegram"); }), d = await r.json() as any; if (!d.ok) throw new Error(`${m}: ${d.description}`); return d.result; };
const url = `${load(env).allow.origin}/webhooks/telegram`, me = await call("getMe"), info = await call("getWebhookInfo");
console.log(`Bot @${me.username} · business connection supported: ${!!me.can_connect_to_business}`);
if (!me.can_connect_to_business) throw new Error("Turn on Business Mode (Secretary/Business mode) for this bot in @BotFather first.");
if (info.url && info.url !== url) throw new Error("BLOCKED: this bot already has a webhook at another address. Use a new, dedicated bot.");
if (process.argv[3] !== "--apply") { console.log(`Checks passed. Run again with --apply to register ${url}`); process.exit(0); }
const secret = await hidden("Webhook secret (same as TELEGRAM_WEBHOOK_SECRET): "); if (!/^[\w-]{32,256}$/.test(secret)) throw new Error("Use at least 32 characters: letters, digits, _ or -");
await call("setWebhook", { url, secret_token: secret, allowed_updates: TELEGRAM_UPDATES, max_connections: 20 });
const after = await call("getWebhookInfo"); console.log(after.url === url ? "Webhook registered." : "Webhook mismatch, check again.");
