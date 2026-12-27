import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useCode, useI18n } from "./lib/i18n.tsx";
const P: Record<string, string> = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", inbox: "M4 5h16v14H4zM4 14h4l2 3h4l2-3h4", users: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M16 4.5a3.5 3.5 0 010 6.5M17.5 14.5c2 .8 3.5 2.8 3.5 5.5", box: "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8", cart: "M4 5h2l2 11h10l2-8H7M9 20h.01M17 20h.01", bot: "M6 9h12v10H6zM12 9V5M9.5 13.5h.01M14.5 13.5h.01M3 13v3M21 13v3", book: "M5 4h10a3 3 0 013 3v13H8a3 3 0 01-3-3zM5 17a3 3 0 013-3h10", play: "M8 5l11 7-11 7z", chart: "M5 20V10M12 20V4M19 20v-7", plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4", card: "M3 6h18v12H3zM3 10h18", gear: "M12 15a3 3 0 100-6 3 3 0 000 6zM12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5L6.8 15M17.2 9l2.6-1.5",
  menu: "M4 7h16M4 12h16M4 17h16", x: "M6 6l12 12M18 6L6 18", back: "M15 5l-7 7 7 7", send: "M4 12l16-8-5 16-3-7z", check: "M5 12.5l4.5 4.5L19 7.5", plus: "M12 5v14M5 12h14", info: "M12 11v6M12 7.5h.01M12 21a9 9 0 100-18 9 9 0 000 18z", shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z", logout: "M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9",
};
export const Icon = ({ n, s = 20 }: { n: string; s?: number }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;
export const Channel = ({ p }: { p: string }) => <span className={`badge-ch ${p}`} role="img" aria-label={p === "telegram" ? "Telegram" : "Messenger"}><svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">{p === "telegram" ? <path d="M21 4L3 11.5l5.5 2L11 20l3-4 5 3.500z" /> : <path d="M12 3C6.700 3 3 6.800 3 11.500c0 2.700 1.200 5 3.200 6.500V21l2.900-1.600c.9.200 1.900.400 2.900.400 5.300 0 9-3.800 9-8.300S17.300 3 12 3zm1 10.800l-2.300-2.400-4.400 2.400 4.900-5.100 2.300 2.400 4.300-2.400z" />}</svg></span>;
export const Avatar = ({ name, p }: { name: string; p?: string }) => <span className="avatar" aria-hidden="true">{[...(name.trim() || "?")][0]}{p && <Channel p={p} />}</span>;
export const Robot = () => <img src="/robot.svg" alt="" width="120" height="120" />;
export const Empty = ({ children }: { children: ReactNode }) => <div className="state"><Robot />{children}</div>;
export function Load({ q, children }: { q: { data: any; error: string | null; loading: boolean; reload: () => void }; children: ReactNode }) {
  const { t } = useI18n(), code = useCode();
  if (q.data) return <>{q.error && <div className="notice warn" role="status">{t("កំពុងបង្ហាញទិន្នន័យចាស់។", "Showing earlier data.")} {code(q.error)} <button className="btn ghost" onClick={q.reload}>{t("សាកម្តងទៀត", "Retry")}</button></div>}{children}</>;
  if (q.error) return <div className="state" role="alert"><p>{code(q.error)}</p><button className="btn" onClick={q.reload}>{t("សាកម្តងទៀត", "Try again")}</button></div>;
  return <div className="stack" aria-busy="true"><span className="sr" role="status">{t("កំពុងផ្ទុក", "Loading")}</span><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>;
}
export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
/** Runs an action with busy, error and success feedback. */
export function useAction() {
  const code = useCode(), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null), t = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(t.current), []);
  const run = async (f: () => Promise<unknown>, done?: string) => { if (busy) return false; setBusy(true); setError(null); try { await f(); if (done) { setOk(done); clearTimeout(t.current); t.current = setTimeout(() => setOk(null), 3000); } return true; } catch (e) { const x = e as { code?: string; message: string; detail?: string }; setError(`${code(x.code ?? x.message)}${x.code === "validation" && x.detail ? ` (${x.detail})` : ""}`); return false; } finally { setBusy(false); } };
  return { busy, error, run, setError, view: <>{error && <div className="notice bad" role="alert">{error}</div>}{ok && <div className="toast" role="status">{ok}</div>}</> };
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), { t } = useI18n(); useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}><div className="row between" style={{ marginBottom: 12, flexWrap: "nowrap" }}><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label={t("បិទ", "Close")}><Icon n="x" /></button></div>{children}</dialog>;
}
/** In-app confirmation. Native confirm() is blocked in some in-app browsers and embedded pages. */
export function ask(message: string): Promise<boolean> {
  return new Promise((done) => {
    const km = document.documentElement.lang !== "en", d = document.createElement("dialog"), p = document.createElement("p"), row = document.createElement("div"); d.setAttribute("aria-label", message); p.textContent = message; row.className = "row"; row.style.marginTop = "16px";
    const end = (v: boolean) => { d.close(); d.remove(); done(v); };
    for (const [label, cls, v] of [[km ? "បាទ/ចាស បន្ត" : "Yes, continue", "btn", true], [km ? "ទេ" : "No", "btn ghost", false]] as const) { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = label; b.onclick = () => end(v); row.append(b); }
    d.append(p, row); d.oncancel = (e) => { e.preventDefault(); end(false); }; document.body.append(d); d.showModal();
  });
}
export const submit = (f: (d: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); f(new FormData(e.currentTarget)); };
export const str = (d: FormData, k: string) => String(d.get(k) ?? "").trim();
export const useWhen = () => { const { lang } = useI18n(); return (v: string | null | undefined, full = true) => { if (!v) return "–"; return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Phnom_Penh", hour: "2-digit", minute: "2-digit", ...(full && { day: "2-digit", month: lang === "km" ? "2-digit" : "short", ...(v.slice(0, 4) !== String(new Date().getFullYear()) && { year: "numeric" }) }) }).format(new Date(v)); }; };
export const LangSwitch = () => { const { lang, setLang } = useI18n(); return <button type="button" className="btn ghost" style={{ padding: "8px 14px" }} onClick={() => setLang(lang === "km" ? "en" : "km")} aria-label={lang === "km" ? "Switch to English" : "ប្តូរទៅខ្មែរ"}>{lang === "km" ? "EN" : "ខ្មែរ"}</button>; };
