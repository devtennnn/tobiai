import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { BrowserRouter, MemoryRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { I18n, useCode, useI18n } from "./lib/i18n.tsx";
import { D1, Session, useSession } from "./lib/session.tsx";
import { DemoWs, LiveWs, useWs } from "./lib/ws.tsx";
import { Icon, LangSwitch } from "./ui.tsx";
import { Auth, BetaAuth, Invite, Landing, Legal, Wordmark } from "./pages/Public.tsx";
import { Agent, Knowledge, Playground } from "./pages/Ai.tsx";
import { Customers, Orders, Products } from "./pages/Business.tsx";
import { Analytics, Dashboard } from "./pages/Insights.tsx";
import { Billing, Connections, NewWorkspace, Onboarding, Platform, Settings } from "./pages/Admin.tsx";
const Inbox = lazy(() => import("./pages/Inbox.tsx"));

export const NAV: [path: string, icon: string, km: string, en: string, el: ReactNode][] = [["", "home", "ផ្ទាំងគ្រប់គ្រង", "Dashboard", <Dashboard />], ["inbox", "inbox", "Inbox", "Inbox", <Inbox />], ["customers", "users", "អតិថិជន", "Customers", <Customers />], ["products", "box", "ផលិតផល", "Products", <Products />], ["orders", "cart", "ការកម្ម៉ង់", "Orders", <Orders />], ["agent", "bot", "ភ្នាក់ងារ AI", "AI Agent", <Agent />], ["knowledge", "book", "ចំណេះដឹង", "Knowledge Base", <Knowledge />], ["playground", "play", "សាកល្បង", "Playground", <Playground />], ["analytics", "chart", "វិភាគទិន្នន័យ", "Analytics", <Analytics />], ["connections", "plug", "ការតភ្ជាប់", "Connections", <Connections />], ["billing", "card", "ការទូទាត់", "Billing", <Billing />], ["settings", "gear", "ការកំណត់", "Settings", <Settings />]];
/** Old preview links such as #/inbox/123 or #knowledge keep working. Unknown ids simply open the list. */
const ALIAS: Record<string, string> = { dashboard: "", home: "", overview: "", chat: "inbox", messages: "inbox", contacts: "customers", catalog: "products", bookings: "orders", "ai-agent": "agent", faq: "knowledge", "knowledge-base": "knowledge", test: "playground", channels: "connections", integrations: "connections", pricing_plans: "billing" };
function legacy(hash: string): string | null {
  const [p, id] = hash.replace(/^#\/?/, "").split(/[/?&=]/); if (!p || ["features", "pricing", "main"].includes(p) || hash.includes("access_token") || hash.includes("error")) return null;
  if (["login", "signup", "demo", "privacy", "terms"].includes(p)) return `/${p}`; const to = ALIAS[p] ?? p; if (!NAV.some(([n]) => n === to)) return null;
  return `/app${to && `/${to}`}${to === "inbox" && id && /^[0-9a-f-]{36}$/.test(id) ? `/${id}` : ""}`;
}
function HashLinks() { const nav = useNavigate(), l = useLocation(); useEffect(() => { const to = legacy(l.hash); if (to) nav(to, { replace: true }); else if (l.hash && l.pathname === "/") document.getElementById(l.hash.slice(1))?.scrollIntoView(); else if (!l.hash) scrollTo(0, 0); }, [l.hash, l.pathname]); return null; }
function Offline() { const { t } = useI18n(), [off, set] = useState(!navigator.onLine); useEffect(() => { const f = () => set(!navigator.onLine); addEventListener("online", f); addEventListener("offline", f); return () => { removeEventListener("online", f); removeEventListener("offline", f); }; }, []); return off ? <div className="offline" role="status">{t("គ្មានអ៊ីនធឺណិត។ សារដែលកំពុងសរសេរនៅរក្សាទុក។", "You are offline. Your unsent text is kept.")}</div> : null; }

function Shell() {
  const { t } = useI18n(), { base, demo, id } = useWs(), s = useSession(), [open, setOpen] = useState(false), l = useLocation(), btn = useRef<HTMLButtonElement>(null), nav = useNavigate(), isInbox = l.pathname.startsWith(`${base}/inbox`), title = NAV.find(([p]) => p && l.pathname.startsWith(`${base}/${p}`)) ?? NAV[0]!;
  useEffect(() => setOpen(false), [l.pathname]);
  useEffect(() => { document.title = `${t(title[2], title[3])} · TOB AI`; }, [title, t]);
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [open]);
  return <div className={`${demo ? "demo" : ""} ${isInbox ? "fix" : ""}`}>{demo && <div className="demo-bar"><span>{base === "/app" ? t("BETA · ទិន្នន័យរក្សាទុក តែជាឆាតសាកល្បង។ កុំបញ្ចូលព័ត៌មានអតិថិជនពិត។", "BETA · Data is saved, but chats are simulated. Do not enter real customer details.") : t("DEMO · ICON HOTEL ជាទិន្នន័យប្រឌិត។ គ្មានសារពិតផ្ញើចេញទេ។", "DEMO · ICON HOTEL is fictional. No real message is sent.")}</span>{base === "/demo" && <Link to="/signup">{t("បង្កើតគណនីពិត", "Create a real account")}</Link>}</div>}<div className="app"><a className="skip" href="#content">{t("រំលងទៅមាតិកា", "Skip to content")}</a>
    <div className="topbar"><button ref={btn} className="icon-btn" aria-label={t("បើកម៉ឺនុយ", "Open menu")} aria-expanded={open} onClick={() => setOpen(true)}><Icon n="menu" /></button><b className="grow">{t(title[2], title[3])}</b><LangSwitch /></div>{open && <button className="scrim open" aria-label={t("បិទម៉ឺនុយ", "Close menu")} onClick={() => setOpen(false)} />}
    <nav className={`side ${open ? "open" : ""}`} aria-label={t("ម៉ឺនុយមេ", "Main menu")}><Wordmark to={base} />{base === "/app" && s.me && s.me.workspaces.length > 1 && <label><span className="sr">{t("អាជីវកម្ម", "Business")}</span><select value={id} onChange={(e) => { localStorage.setItem("tob.ws", e.target.value); nav("/app"); dispatchEvent(new Event("tob-ws")); }}>{s.me.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}{NAV.map(([p, i, km, en]) => <NavLink key={p} end={!p} to={`${base}${p && `/${p}`}`} className="nav"><Icon n={i} />{t(km, en)}</NavLink>)}<div className="foot stack s">{s.me?.platform_admin && !demo && <Link className="nav" to="/platform"><Icon n="shield" />{t("គ្រប់គ្រងប្រព័ន្ធ", "Platform")}</Link>}<LangSwitch />{base === "/demo" ? <Link className="btn ghost" to="/">{t("ចាកចេញពី Demo", "Exit demo")}</Link> : <button className="btn ghost" onClick={() => void s.signOut()}><Icon n="logout" />{t("ចាកចេញ", "Sign out")}</button>}</div></nav>
    <main className={`main ${isInbox ? "flush" : ""}`} id="content"><Suspense fallback={<div className="skeleton" />}><Routes>{NAV.map(([p, , , , el]) => <Route key={p} path={p} element={el} />)}<Route path="inbox/:id" element={<Inbox />} /><Route path="onboarding" element={<Onboarding />} /><Route path="*" element={<Navigate to={base} replace />} /></Routes></Suspense></main></div></div>;
}
function Live() {
  const s = useSession(), l = useLocation(), code = useCode(), { t } = useI18n(), [, tick] = useState(0); useEffect(() => { const f = () => tick((n) => n + 1); addEventListener("tob-ws", f); return () => removeEventListener("tob-ws", f); }, []);
  if (!s.ready) return <main className="auth"><div className="skeleton" style={{ width: 260 }} aria-label={t("កំពុងផ្ទុក", "Loading")} /></main>;
  if (!s.signedIn) return <Navigate to={`/login?next=${encodeURIComponent(l.pathname)}`} replace />; if (s.recovery) return <Navigate to="/reset" replace />;
  if (!s.me) return <main className="auth"><div className="card stack"><p>{code(s.error)}</p><button className="btn" onClick={() => void s.reload()}>{t("សាកម្តងទៀត", "Try again")}</button><button className="btn ghost" onClick={() => void s.signOut()}>{t("ចាកចេញ", "Sign out")}</button></div></main>;
  const w = s.me.workspaces.find((x) => x.id === localStorage.getItem("tob.ws")) ?? s.me.workspaces[0]; if (!w) return <NewWorkspace />;
  if (!w.onboarding.done && l.pathname === "/app" && w.role !== "staff") return <Navigate to="/app/onboarding" replace />;
  return <LiveWs key={w.id} id={w.id}><Shell /></LiveWs>;
}
// The shareable beta is one file without a server, so it keeps its route in memory.
const Router = import.meta.env.MODE === "beta" ? MemoryRouter : BrowserRouter;
export const App = () => <I18n><Session><Router><HashLinks /><Offline /><Routes><Route path="/" element={<Landing />} /><Route path="/features" element={<Navigate to="/#features" replace />} /><Route path="/pricing" element={<Navigate to="/#pricing" replace />} />{(["privacy", "terms", "data-deletion", "support"] as const).map((k) => <Route key={k} path={`/${k}`} element={<Legal kind={k} />} />)}{(["login", "signup", "forgot", "reset"] as const).map((m) => <Route key={m} path={`/${m}`} element={D1 ? <BetaAuth key="beta" mode={m} /> : <Auth key={m} mode={m} />} />)}<Route path="/invite/:token" element={<Invite />} /><Route path="/platform" element={<Platform />} /><Route path="/demo/*" element={<DemoWs><Shell /></DemoWs>} /><Route path="/app/*" element={<Live />} /><Route path="*" element={<Navigate to="/" replace />} /></Routes></Router></Session></I18n>;
