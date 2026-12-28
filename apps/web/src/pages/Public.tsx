import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { formatMoney } from "@tob/shared";
import { call } from "../lib/api.ts";
import { useCode, useI18n } from "../lib/i18n.tsx";
import { FacebookChoice, FacebookResult } from "./Facebook.tsx";
import { D1, supabase, useSession } from "../lib/session.tsx";
import { Channel, Field, Icon, LangSwitch, Robot, str, submit, useAction } from "../ui.tsx";

export const Wordmark = ({ to = "/" }: { to?: string }) => <Link to={to} className="wordmark"><img src="/robot.svg" alt="" width="36" height="36" /><span>TOB <b>AI</b></span></Link>;
interface Config { plans: { code: string; name: string; price_usd_cents: number; ai_replies: number; channel_rule: string; channels_per_provider: number; seats: number }[]; settings: { business_details?: Record<string, string> } }
/** Shown only if the API cannot be reached; the server's plan table is authoritative. */
const DRAFT: Config["plans"] = [{ code: "receptionist", name: "AI Receptionist", price_usd_cents: 1500, ai_replies: 1500, channel_rule: "one_total", channels_per_provider: 1, seats: 1 }, { code: "sales_agent", name: "AI Sales Agent", price_usd_cents: 2900, ai_replies: 5000, channel_rule: "per_provider", channels_per_provider: 1, seats: 3 }, { code: "sales_team", name: "AI Sales Team", price_usd_cents: 5900, ai_replies: 12000, channel_rule: "per_provider", channels_per_provider: 3, seats: 10 }];
export function useConfig() { const [c, set] = useState<Config>({ plans: DRAFT, settings: {} }); useEffect(() => { if (!["beta", "d1"].includes(import.meta.env.MODE)) call<Config>("GET", "/public/config").then(set).catch(() => {}); }, []); return c; }
function Head() {
  const { t } = useI18n(), { signedIn } = useSession();
  return <header className="site-head"><div className="in"><Wordmark /><nav aria-label={t("ម៉ឺនុយ", "Menu")}><Link className="opt" to="/#features">{t("មុខងារ", "Features")}</Link><Link className="opt" to="/#pricing">{t("តម្លៃ", "Pricing")}</Link><Link className="opt" to="/demo">Demo</Link><LangSwitch />{signedIn ? <Link className="btn" to="/app">{t("ចូលផ្ទាំង", "Dashboard")}</Link> : <><Link to="/login" className="signin">{t("ចូលគណនី", "Sign in")}</Link><Link className="btn start" to="/signup">{t("ចាប់ផ្តើម", "Sign up")}</Link></>}</nav></div></header>;
}
function Foot() {
  const { t } = useI18n(); return <footer className="site"><div className="in"><Wordmark /><Link to="/login">{t("ចូលគណនី", "Sign in")}</Link><Link to="/privacy">{t("ឯកជនភាព", "Privacy")}</Link><Link to="/terms">{t("លក្ខខណ្ឌ", "Terms")}</Link><Link to="/data-deletion">{t("លុបទិន្នន័យ", "Data deletion")}</Link><Link to="/support">{t("ជំនួយ", "Support")}</Link></div></footer>;
}
export function PlanCards({ action, plans }: { action?: (code: string) => ReactNode; plans: Config["plans"] }) {
  const { t } = useI18n();
  return <div className="cards">{plans.map((p, i) => <div key={p.code} className={`card plan stack ${i === 1 ? "top" : ""}`}><h3>{p.name}</h3><div><span className="price">{formatMoney(p.price_usd_cents, "USD")}</span> <span className="muted">/ {t("ខែ", "month")}</span></div><ul>
    {[t(`ចម្លើយ AI ${p.ai_replies.toLocaleString()} ក្នុងមួយខែ`, `${p.ai_replies.toLocaleString()} AI replies a month`), p.channel_rule === "one_total" ? t("Facebook Page 1 ឬ Telegram Business 1", "One Facebook Page or one Telegram Business") : t(`Facebook Page ${p.channels_per_provider} និង Telegram Business ${p.channels_per_provider}`, `${p.channels_per_provider} Facebook Page${p.channels_per_provider > 1 ? "s" : ""} and ${p.channels_per_provider} Telegram Business`), t(`សមាជិក ${p.seats} នាក់`, `${p.seats} team seat${p.seats > 1 ? "s" : ""}`)].map((x) => <li key={x}><Icon n="check" /><span>{x}</span></li>)}</ul>{action?.(p.code)}</div>)}</div>;
}
function Preview() {
  const { t } = useI18n(), [tg, setTg] = useState(false), [choice, select] = useState(0);
  const items = tg ? [
    [t("ដឹកជញ្ជូន","Delivery"),t("បង មានដឹកដល់ផ្ទះទេ?","Do you deliver?"),t("មានបង 😊 ក្នុងក្រុងភ្នំពេញ ថ្លៃដឹក ៦,០០០៛។","Yes 😊 Delivery in Phnom Penh is 6,000 KHR.")],
    [t("ម៉ោងបើក","Hours"),t("ហាងបើកម៉ោងប៉ុន្មាន?","When do you open?"),t("ហាងបើករាល់ថ្ងៃ ពីម៉ោង ៨ ព្រឹក ដល់ ៧ យប់។","We're open daily from 8 am to 7 pm.")],
    [t("ការទូទាត់","Payment"),t("អាចស្កេនបានទេ?","Can I pay by QR?"),t("បានបង! អាចបង់តាម KHQR ពេលទទួលទំនិញ។","Yes! You can pay by KHQR on delivery.")]
  ] : [
    [t("សេវាកម្ម","Services"),t("បង មានសេវាអ្វីខ្លះ?","What services do you offer?"),t("យើងមានសេវារចនាឡូហ្គោ និងផ្ទាំងផ្សព្វផ្សាយបង។","We design logos and posters.")],
    [t("របៀបចាប់ផ្តើម","Getting started"),t("ត្រូវផ្ញើអ្វីខ្លះ?","What should I send?"),t("សូមផ្ញើឈ្មោះអាជីវកម្ម និងពណ៌ដែលបងចូលចិត្ត។","Please send your business name and preferred colors.")],
    [t("ឯកសារ","Files"),t("អាចយកជា PNG បានអត់?","Can I get a PNG?"),t("បានបង យើងផ្ដល់ជូនទាំង PNG និង SVG។","Yes, we provide both PNG and SVG files.")]
  ];
  return <div className="sample">
    <div className="switches">{["Messenger","Telegram"].map((p,i)=><button key={p} aria-pressed={tg===!!i} onClick={()=>{setTg(!!i);select(0)}}><Channel p={p.toLowerCase()}/>{p}</button>)}</div>
    <div className="example"><span>{t("សន្ទនាគំរូ","Sample conversation")}</span></div>
    <div className="dialogue" aria-live="polite" key={String(tg)+choice}>
      <div className="visitor"><span>ស</span><div><small>{t("សុភា","Sophea")}</small><p>{items[choice]![1]}</p></div></div>
      <div className="assistant"><div><small>TOB AI ✦</small><p>{items[choice]![2]}</p></div><Robot/></div>
    </div>
    <div className="prompts">{items.map(([q],i)=><button key={q} aria-pressed={i===choice} onClick={()=>select(i)}>{q}</button>)}</div>
  </div>;
}
export function Landing() {
  const { t } = useI18n(), { plans } = useConfig(); useEffect(() => { const id = location.hash.slice(1); if (id) document.getElementById(id)?.scrollIntoView(); }, []);
  const features: [string, string, string][] = [["inbox", t("Inbox តែមួយ", "One inbox"), t("សារពី Messenger និង Telegram Business នៅកន្លែងតែមួយ មានអ្នកទទួលខុសត្រូវ និងកំណត់ចំណាំផ្ទៃក្នុង។", "Messenger and Telegram Business messages together, with assignment and internal notes.")], ["bot", t("AI ឆ្លើយជាខ្មែរ", "AI that replies in Khmer"), t("យល់ខ្មែរ ខ្មែរសរសេរអក្សរឡាតាំង និងអង់គ្លេស។ ឆ្លើយតែពីព័ត៌មានដែលអ្នកអនុម័ត។", "Understands Khmer, Khmer in Latin letters and English. Answers only from facts you approve.")], ["users", t("មនុស្សគ្រប់គ្រង", "People stay in charge"), t("ចុច «ទទួលឆ្លើយ» ពេលណាក៏បាន AI នឹងឈប់។ ការទូទាត់ និងការបញ្ជាក់កក់ ធ្វើដោយបុគ្គលិក។", "Take over at any time and the AI stops. Payments and booking confirmations are always handled by staff.")], ["cart", t("សំណើកក់ និងកម្ម៉ង់", "Bookings and orders"), t("AI ប្រមូលថ្ងៃ ចំនួនភ្ញៀវ និងប្រភេទបន្ទប់ បង្កើតជាសំណើឱ្យបុគ្គលិកពិនិត្យ។", "The AI collects dates, guests and room type, and creates a request for staff to check.")], ["book", t("ចំណេះដឹងអាជីវកម្ម", "Your business knowledge"), t("សំណួរញឹកញាប់ ផលិតផល បន្ទប់ និងតម្លៃជា USD ឬរៀល។", "FAQs, products, rooms and prices in USD or riel.")], ["play", t("សាកមុនប្រើ", "Test before going live"), t("សាកសំណួរ ហើយមើលថា AI យកព័ត៌មានណាមកឆ្លើយ។ មិនផ្ញើទៅអតិថិជនទេ។", "Try questions and see which facts were used. Nothing is sent to customers.")]];
  return <><a className="skip" href="#main">{t("រំលងទៅមាតិកា","Skip to content")}</a><Head/><main id="main">
    <section className="hero"><div className="in">
      <div className="pitch">
        <div className="eyebrow"><i/> {t("ជំនួយការ AI សម្រាប់អាជីវកម្មខ្មែរ","AI assistant for Cambodian businesses")}</div>
        <h1>{t("ឆ្លើយសារអតិថិជន","Customer replies,")}<br/><em>{t("ជាភាសាខ្មែរ","fluent in Khmer")}</em></h1>
        <p className="lead">{t("TOB AI ជួយក្រុមរបស់អ្នករៀបចំសារ Messenger និង Telegram ក្នុងប្រអប់សារតែមួយ និងព្រាងចម្លើយតាមព័ត៌មានហាងរបស់អ្នក។","Bring Messenger and Telegram into one inbox. Draft answers using your business details and take over any conversation.")}</p>
        <div className="row"><Link className="btn" to="/demo"><Icon n="play" s={18}/>{t("សាកល្បង Demo","Explore demo")}</Link><Link className="btn glass" to="/signup">{t("ចុះឈ្មោះ","Sign up")} <span>→</span></Link></div>
      </div><Preview/>
    </div></section>
    <section className="section" id="features"><h2>{t("អ្វីដែល TOB AI ធ្វើបាន", "What TOB AI does")}</h2><p>{t("សាងសម្រាប់អាជីវកម្មកម្ពុជា៖ សណ្ឋាគារ ហាង ភោជនីយដ្ឋាន និងសេវាកម្ម។", "Built for businesses in Cambodia: hotels, shops, restaurants and services.")}</p><div className="cards">{features.map(([i, h, b]) => <Link className="card" key={h} to={"/demo/"+(i==="bot"?"agent":i==="users"?"customers":i==="cart"?"orders":i==="book"?"knowledge":i==="play"?"playground":"inbox")} ><span className="ic"><Icon n={i} /></span><h3>{h}</h3><p className="muted">{b}</p></Link>)}</div>
      <p className="pilot">{t("គំរូសម្រាប់សាកល្បង • មិនផ្ញើសារពិតទៅអតិថិជនទេ។","Demo conversations are simulated. No messages are sent to customers.")}</p></section>
    <section className="section" id="pricing" style={{ paddingTop: 0 }}><h2>{t("តម្លៃ", "Pricing")}</h2><p>{t("តម្លៃព្រាង មិនទាន់បើកទូទាត់។ ", "Draft prices; payment is not open yet. ")}</p><PlanCards plans={plans} action={() => <Link className="btn soft block" to="/signup">{t("ចុះឈ្មោះ", "Sign up")}</Link>} /></section></main><Foot /></>;
}

const Fallback = "[ម្ចាស់ប្រព័ន្ធត្រូវបំពេញ / to be completed by the owner]";
export function Legal({ kind }: { kind: "privacy" | "terms" | "data-deletion" | "support" }) {
  const { t } = useI18n(), d = useConfig().settings.business_details ?? {}, [q] = useSearchParams(), [status, setStatus] = useState<string | null>(null), code = q.get("code"), s = (k: string) => d[k] || Fallback;
  useEffect(() => { if (code && kind === "data-deletion") call("GET", `/public/deletion/${encodeURIComponent(code)}`).then((r) => setStatus(r.status)).catch(() => setStatus("not_found")); }, [code, kind]);
  const contact = <p>{s("legal_name")}<br />{t("អ៊ីមែល", "Email")}: {s("support_email")}<br />{t("ទូរស័ព្ទ", "Phone")}: {s("support_phone")}<br />{t("អាសយដ្ឋាន", "Address")}: {s("address")}</p>;
  return <><Head /><main className="prose">{kind === "privacy" ? <><h1>{t("សេចក្តីជូនដំណឹងអំពីឯកជនភាព", "Privacy notice")}</h1>
    <h2>{t("យើងប្រមូលអ្វីខ្លះ", "What we collect")}</h2><p>{t("គណនីបុគ្គលិក (អ៊ីមែល ឈ្មោះ លេខសម្គាល់ Google សម្រាប់ការចូលដោយ Google និងអ៊ីមែលបញ្ជាក់តាម Resend ហើយបើចូលដោយ Facebook៖ ឈ្មោះ និងលេខសម្គាល់ Facebook សម្រាប់ app នេះ), លទ្ធផលពិនិត្យសិទ្ធិ Page (ឈ្មោះ Page និងតួនាទីរបស់អ្នក រយៈពេល 7 ថ្ងៃ), ព័ត៌មានអាជីវកម្ម, សារដែលអតិថិជនផ្ញើមក Page ឬ Telegram Business ដែលបានភ្ជាប់, ឈ្មោះបង្ហាញ និងព័ត៌មានកក់ដែលអតិថិជនផ្តល់។", "Staff accounts (email, name, Google account ID for Google login, email sent via Resend for verification, with Facebook sign-in, your Facebook name and app-specific ID), the result of a Page permission check (Page names and your roles, for 7 days), business information, messages customers send to the connected Page or Telegram Business account, display names, and booking details the customer gives.")}</p>
    <h2>{t("អ្វីដែលផ្ញើទៅ AI", "What is sent to the AI provider")}</h2><p>{t("ពេល AI ត្រូវឆ្លើយ យើងផ្ញើទៅ Google Gemini៖ សារបច្ចុប្បន្ន សារចុងក្រោយយ៉ាងច្រើន 10 ក្នុងឆាតនោះ និងព័ត៌មានដែលអាជីវកម្មបានអនុម័ត។ យើងមិនបញ្ជូនឈ្មោះ លេខទូរស័ព្ទក្នុងប្រវត្តិអតិថិជន លេខសម្គាល់ រូបភាព ឬឯកសារទេ។ សារសំឡេងក្នុងឆាតដែលម្ចាស់អាជីវកម្មបានអនុញ្ញាត ត្រូវផ្ញើទៅបម្លែងជាអក្សរ។ បើអតិថិជនសរសេរព័ត៌មានផ្ទាល់ខ្លួនក្នុងសារ វាអាចត្រូវបានបញ្ជូន។", "When the AI needs to answer, we send Google Gemini the current message, up to 10 recent messages from that chat, and facts the business approved. We do not send profile names, phone numbers from customer profiles, identifiers, pictures or files. Voice messages in chats the business owner has allowed are sent to be turned into text. If a customer writes personal details in a message, those may be included.")}</p>
    <h2>{t("ការរក្សាទុក និងការលុប", "Retention and deletion")}</h2><p>{t("សាររក្សាទុកតាមរយៈពេលដែលអាជីវកម្មកំណត់ (លំនាំដើម 365 ថ្ងៃ)។ អាជីវកម្មអាចលុបអតិថិជនម្នាក់ៗ ឬលុបទាំងស្រុង។", "Messages are kept for the period the business sets (365 days by default). A business can delete one customer or everything.")}</p><h2>{t("ទំនាក់ទំនង", "Contact")}</h2>{contact}</>
    : kind === "terms" ? <><h1>{t("លក្ខខណ្ឌប្រើប្រាស់", "Terms of use")}</h1><p className="notice warn">{t("ព្រាង៖ ត្រូវឱ្យអ្នកច្បាប់ពិនិត្យមុនបើកឱ្យសាធារណៈ។", "Draft: needs legal review before public launch.")}</p><h2>{t("ការប្រើប្រាស់", "Use of the service")}</h2><p>{t("អាជីវកម្មទទួលខុសត្រូវលើព័ត៌មាន និងតម្លៃដែលខ្លួនអនុម័ត។ ហាមប្រើសម្រាប់ផ្សាយសារច្រើនទៅអតិថិជន ឬបំពានច្បាប់ Meta និង Telegram។", "The business is responsible for the facts and prices it approves. The service must not be used for bulk messaging or to break Meta or Telegram rules.")}</p><h2>{t("ចម្លើយ AI", "AI replies")}</h2><p>{t("AI អាចខុស។ វាមិនបញ្ជាក់ការកក់ ឬការទូទាត់ទេ បុគ្គលិកត្រូវពិនិត្យ។", "AI can be wrong. It never confirms bookings or payments; staff must check.")}</p><h2>{t("ទំនាក់ទំនង", "Contact")}</h2>{contact}</>
    : kind === "support" ? <><h1>{t("ជំនួយ", "Support")}</h1>{contact}</>
    : <><h1>{t("ការលុបទិន្នន័យ", "Data deletion")}</h1>{code && <p className="notice" role="status">{t("ស្ថានភាពសំណើ", "Request status")}: <b>{status === "completed" ? t("បានលុបការតភ្ជាប់ និងសិទ្ធិ Facebook", "Facebook connection and credentials deleted") : status === "not_found" ? t("រកកូដមិនឃើញ", "Code not found") : "…"}</b></p>}<h2>{t("ម្ចាស់អាជីវកម្ម", "Business owners")}</h2><p>{t("ចូល ការកំណត់ → លុបអាជីវកម្ម។ ទិន្នន័យត្រូវលុបជាអចិន្ត្រៃយ៍ក្រោយ 7 ថ្ងៃ ហើយអាចបោះបង់មុនពេលនោះ។ ដើម្បីដកសិទ្ធិ Facebook អាចដក TOB AI ចេញពី Facebook Settings → Business integrations។", "Open Settings → Delete business. Data is permanently deleted after 7 days and can be cancelled before then. To remove Facebook access, remove TOB AI under Facebook Settings → Business integrations.")}</p><h2>{t("អតិថិជននៃអាជីវកម្ម", "Customers of a business")}</h2><p>{t("សូមទាក់ទងអាជីវកម្មដែលអ្នកបានសរសេរទៅ ឬទាក់ទងយើងខាងក្រោម។", "Contact the business you wrote to, or contact us below.")}</p>{contact}</>}</main><Foot /></>;
}

import { Gate, Identity } from "./Identity.tsx";
export function KeyAuth({ mode }: { mode: string }) {
  const { t } = useI18n(), a = useAction(), s = useSession(), nav = useNavigate(), [key, setKey] = useState<string | null>(null), [copied, setCopied] = useState(false), join = mode === "signup", [fresh, setFresh] = useState(() => new URLSearchParams(location.search).get("fb") === "new");
  if (key) return <main className="auth"><div className="card stack"><Wordmark /><h1 style={{ fontSize: "1.4rem" }}>{t("រក្សាទុកសោរបស់អ្នក", "Save your key")}</h1><p>{t("ប្រើសោនេះដើម្បីចូលម្តងទៀត ឬលើឧបករណ៍ផ្សេង។ បង្ហាញតែម្តង ហើយយើងមិនអាចរកវិញបានទេ។ កុំឱ្យអ្នកណា។", "Use this key to sign in again or on another device. It is shown once and cannot be recovered. Do not share it.")}</p><code className="notice" style={{ wordBreak: "break-all", fontSize: "1.1rem" }}>{key}</code><button className="btn ghost" onClick={() => void navigator.clipboard.writeText(key).then(() => setCopied(true))}>{copied ? t("បានចម្លង", "Copied") : t("ចម្លងសោ", "Copy key")}</button><button className="btn" onClick={() => void s.reload().then(() => nav("/app", { replace: true }))}>{t("ខ្ញុំរក្សាទុកហើយ បន្ត", "I saved it, continue")}</button></div></main>;
  if (s.signedIn) return <Navigate to="/app" replace />;
  if (fresh) return <main className="auth"><div className="card stack"><div className="row between"><Wordmark /><LangSwitch /></div><h1 style={{ fontSize: "1.5rem" }}>{t("ចូលដោយ Facebook", "Continue with Facebook")}</h1><FacebookChoice onKey={setKey} /><button type="button" className="btn ghost" onClick={() => { setFresh(false); nav("/login", { replace: true }); }}>{t("ត្រឡប់", "Back")}</button></div></main>;
  return <Gate><FacebookResult /><Identity key={mode} join={join} legacy={<form key={mode} className="stack" onSubmit={submit((d) => void a.run(async () => { if (join) setKey((await call("POST", "/auth/signup", { name: str(d, "name") })).key); else { await call("POST", "/auth/login", { key: str(d, "code") }); await s.reload(); nav("/app", { replace: true }); } }))}>{join && <Field label={t("ឈ្មោះ", "Name")}><input name="name" required maxLength={60} autoComplete="nickname" /></Field>}{!join && <Field label={t("សោរបស់អ្នក (TOB-…)", "Your key (TOB-…)")}><input name="code" type="password" required maxLength={100} autoComplete="current-password" autoCapitalize="characters" spellCheck={false} /></Field>}{a.view}<button className="btn block" disabled={a.busy}>{join ? t("បង្កើតគណនី", "Create an account") : t("ចូលគណនី", "Sign in")}</button></form>}/></Gate>;
}
export function Auth({ mode }: { mode: "login" | "signup" | "forgot" | "reset" }) {
  const { t } = useI18n(), a = useAction(), nav = useNavigate(), s = useSession(), [q] = useSearchParams(), [sent, setSent] = useState<string | null>(null), code = useCode();
  const next = q.get("next")?.startsWith("/") && !q.get("next")!.startsWith("//") ? q.get("next")! : "/app";
  const [linkError] = useState(() => /error_code=/.test(location.hash));
  if (s.signedIn && mode !== "reset" && !s.recovery) return <Navigate to={next} replace />;
  const ok = <T extends { error: { code?: string; message: string } | null }>(r: T) => { if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code ?? "network" }); return r; };
  const go = submit((d) => void a.run(async () => {
    const email = str(d, "email"), password = String(d.get("password") ?? ""), origin = location.origin;
    if (mode === "login") { const r = await supabase!.auth.signInWithPassword({ email, password }); if (r.error?.code === "email_not_confirmed") setSent(email); ok(r); nav(next, { replace: true }); }
    if (mode === "signup") { ok(await supabase!.auth.signUp({ email, password, options: { emailRedirectTo: `${origin}${next}` } })); setSent(email); }
    if (mode === "forgot") { ok(await supabase!.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/reset` })); setSent(email); }
    if (mode === "reset") { ok(await supabase!.auth.updateUser({ password })); s.endRecovery(); nav("/app", { replace: true }); }
  }));
  const title = { login: t("ចូលគណនី", "Sign in"), signup: t("បង្កើតគណនី", "Create an account"), forgot: t("ភ្លេចពាក្យសម្ងាត់", "Reset your password"), reset: t("កំណត់ពាក្យសម្ងាត់ថ្មី", "Choose a new password") }[mode];
  return <main className="auth"><div className="card stack"><div className="row between"><Wordmark /><LangSwitch /></div><h1 style={{ fontSize: "1.5rem" }}>{title}</h1>{linkError && <p className="notice warn">{code("link_expired")}</p>}
    {!supabase ? <p className="notice warn">{t("ការចូលគណនីមិនទាន់កំណត់។ សូមសាក Demo ជាមុន។", "Sign-in is not configured yet. Try the demo meanwhile.")}</p>
    : sent && mode !== "login" ? <><p className="notice good" role="status">{t(`បើ ${sent} អាចប្រើបាន យើងបានផ្ញើតំណទៅហើយ។ សូមពិនិត្យអ៊ីមែល និង Spam។`, `If ${sent} can be used, we have sent a link. Check your inbox and spam folder.`)}</p>{mode === "signup" && <button className="btn ghost" disabled={a.busy} onClick={() => void a.run(async () => ok(await supabase!.auth.resend({ type: "signup", email: sent, options: { emailRedirectTo: `${location.origin}${next}` } })), t("បានផ្ញើម្តងទៀត", "Sent again"))}>{t("ផ្ញើម្តងទៀត", "Send again")}</button>}{a.view}</>
    : <form className="stack" onSubmit={go}>{mode !== "reset" && <Field label={t("អ៊ីមែល", "Email")}><input name="email" type="email" required autoComplete="email" inputMode="email" /></Field>}{mode !== "forgot" && <Field label={t("ពាក្យសម្ងាត់", "Password")} hint={mode === "login" ? undefined : t("យ៉ាងតិច 8 តួ", "At least 8 characters")}><input name="password" type="password" required minLength={mode === "login" ? 1 : 8} autoComplete={mode === "login" ? "current-password" : "new-password"} /></Field>}{a.view}{sent && <button type="button" className="btn ghost" onClick={() => void a.run(async () => ok(await supabase!.auth.resend({ type: "signup", email: sent })), t("បានផ្ញើម្តងទៀត", "Sent again"))}>{t("ផ្ញើតំណបញ្ជាក់ម្តងទៀត", "Resend confirmation")}</button>}<button className="btn block" disabled={a.busy}>{title}</button></form>}
    <div className="row between small">{mode === "login" ? <><Link to={`/signup?next=${encodeURIComponent(next)}`}>{t("បង្កើតគណនី", "Create an account")}</Link><Link to="/forgot">{t("ភ្លេចពាក្យសម្ងាត់?", "Forgot password?")}</Link></> : <Link to={`/login?next=${encodeURIComponent(next)}`}>{t("ចូលគណនី", "Sign in")}</Link>}<Link to="/demo">{t("សាក Demo", "Try the demo")}</Link></div>{mode === "signup" && <p className="small muted">{t("ដោយបន្ត អ្នកយល់ព្រមតាម ", "By continuing you agree to the ")}<Link to="/terms">{t("លក្ខខណ្ឌ", "terms")}</Link> · <Link to="/privacy">{t("ឯកជនភាព", "privacy notice")}</Link></p>}</div></main>;
}
export function Invite() {
  const { t } = useI18n(), { token = "" } = useParams(), s = useSession(), a = useAction(), nav = useNavigate();
  if (s.ready && !s.signedIn) return <Navigate to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} replace />;
  return <main className="auth"><div className="card stack"><Wordmark /><Robot /><h1 style={{ fontSize: "1.4rem" }}>{t("ចូលរួមក្រុម", "Join the team")}</h1><p className="muted">{s.me?.email}</p>{a.view}<button className="btn" disabled={a.busy || !s.me} onClick={() => void a.run(async () => { const r = await call("POST", "/invitations/accept", { token }); localStorage.setItem("tob.ws", r.workspace_id); await s.reload(); nav("/app", { replace: true }); })}>{t("ទទួលយកការអញ្ជើញ", "Accept invitation")}</button><button className="btn ghost" onClick={() => void s.signOut()}>{t("ប្រើគណនីផ្សេង", "Use another account")}</button></div></main>;
}
