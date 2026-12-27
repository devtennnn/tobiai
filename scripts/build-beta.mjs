/** Builds the browser-only demo as one self-contained HTML file: no server, no database, fictional data. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "vite";
const { output } = await build({ root: "apps/web", mode: "beta", logLevel: "warn", define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '""' }, build: { write: false, assetsInlineLimit: 1e8, rolldownOptions: { output: { codeSplitting: false } } } });
const js = output.find((o) => o.type === "chunk").code, css = output.find((o) => o.fileName.endsWith(".css")).source, robot = `data:image/svg+xml;base64,${readFileSync("apps/web/public/robot.svg").toString("base64")}`;
const html = `<!DOCTYPE html>
<html lang="km"><head><meta charset="utf-8"><title>TOB AI Beta</title>
<meta name="claude:search" content="Private beta demo of TOB AI, a Khmer assistant and shared inbox for business messages. Try the landing page, inbox, AI drafts, playground, products, bookings and analytics with a fictional hotel. Violet and lavender interface in Khmer and English. No real messages are sent.">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>${css}</style>
<script>try{localStorage.getItem("x")}catch{const m=new Map;Object.defineProperty(window,"localStorage",{value:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}})}</script>
</head><body><div id="root"></div><script type="module">${js.replaceAll("/robot.svg", () => robot).replaceAll("</script", "<\\/script")}</script></body></html>`;
mkdirSync("dist", { recursive: true }); writeFileSync("dist/tob-ai-beta.html", html); console.log(`dist/tob-ai-beta.html ${(html.length / 1024).toFixed(0)} KB`);
