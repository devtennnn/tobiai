import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, call, type Call } from "./api.ts";
import { createDemo } from "./demo.ts";
import { D1, supabase, useSession } from "./session.tsx";
export interface Ws { id: string; name: string; role: "owner" | "admin" | "staff"; demo: boolean; api: Call; base: string; version: number; admin: boolean }
const Ctx = createContext<Ws>(null as never); export const useWs = () => useContext(Ctx);
/** Live workspace: `api("GET", "/faqs")` is scoped to it. Realtime only says "something changed"; data always comes from the API. */
export function LiveWs({ id, children }: { id: string; children: ReactNode }) {
  const { me } = useSession(), w = me!.workspaces.find((x) => x.id === id)!, [version, setVersion] = useState(0);
  const api = useCallback<Call>(async (m, p, b) => { const r = await call(m, `/w/${id}${p}`, b); if (D1 && m !== "GET" && !p.endsWith("/read")) setVersion((v) => v + 1); return r; }, [id]);
  useEffect(() => {
    let live = false, timer: ReturnType<typeof setTimeout> | undefined; const bump = () => { clearTimeout(timer); timer = setTimeout(() => setVersion((v) => v + 1), 250); };
    if (D1) { // one-row check; data is refetched only after a real change
      let last: number | undefined, busy = false; const look = () => { if (document.hidden || !navigator.onLine || busy) return; busy = true; call<{ version: number }>("GET", `/w/${id}/version`).then((r) => { if (last !== undefined && r.version !== last) bump(); last = r.version; }).catch(() => {}).finally(() => { busy = false; }); }; look(); let tick = 0; const every = setInterval(() => { if (++tick % 4 === 0 || location.pathname.startsWith("/app/inbox")) look(); }, 2000); document.addEventListener("visibilitychange", look);
      return () => { clearInterval(every); clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
    }
    const ch = import.meta.env.VITE_SUPABASE_URL ? supabase?.channel(`ws:${id}`, { config: { private: true } }).on("broadcast", { event: "changed" }, bump).subscribe((s) => { live = s === "SUBSCRIBED"; }) : undefined;
    let n = 0; const poll = setInterval(() => { if (!D1 && !document.hidden && navigator.onLine && (!live || ++n % 10 === 0)) bump(); }, 6000), vis = () => { if (!document.hidden) bump(); };
    document.addEventListener("visibilitychange", vis); window.addEventListener("online", bump);
    return () => { clearInterval(poll); clearTimeout(timer); document.removeEventListener("visibilitychange", vis); window.removeEventListener("online", bump); if (ch) void supabase?.removeChannel(ch); };
  }, [id]);
  return <Ctx.Provider value={{ id, name: w.name, role: w.role, demo: w.is_demo, api, base: "/app", version, admin: w.role !== "staff" }}>{children}</Ctx.Provider>;
}
/** Public demo: runs entirely in this tab with fictional data. It has no network access at all. */
export function DemoWs({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0), demo = useRef<Call>(null); demo.current ??= createDemo(() => setVersion((v) => v + 1));
  return <Ctx.Provider value={{ id: "demo", name: "ICON HOTEL (Demo)", role: "owner", demo: true, api: demo.current, base: "/demo", version, admin: true }}>{children}</Ctx.Provider>;
}
/** Loads `path`, keeps the previous data while refreshing, and refetches on realtime changes. */
export function useData<T = any>(path: string | null) {
  const { api, version } = useWs(), [s, set] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null }), [n, setN] = useState(0);
  useEffect(() => { if (path == null) return; let on = true; api<T>("GET", path).then((data) => on && set({ path, data, error: null }), (e: ApiError) => on && set((p) => ({ path, data: p.path === path ? p.data : null, error: e.code }))); return () => { on = false; }; }, [api, path, version, n]);
  const cur = s.path === path; return { data: cur ? s.data : null, error: cur ? s.error : null, loading: !cur, reload: () => setN((x) => x + 1) };
}
