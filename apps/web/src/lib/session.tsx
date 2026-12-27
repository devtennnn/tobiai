import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { call, setTokenSource } from "./api.ts";
// Both values are public by design. Local development uses the auth stand-in from scripts/dev.ts.
const url = import.meta.env.VITE_SUPABASE_URL || (import.meta.env.DEV ? "http://localhost:54321" : ""), key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || (import.meta.env.DEV ? "local" : "");
/** The free beta stores accounts in Cloudflare D1 and uses an HttpOnly cookie instead of Supabase. */
export const D1 = import.meta.env.MODE === "d1";
export const supabase: SupabaseClient | null = !D1 && url && key ? createClient(url, key) : null;
setTokenSource(async () => (await supabase?.auth.getSession())?.data.session?.access_token ?? null);
export interface Me { user_id: string; email: string; platform_admin: boolean; profile: { display_name: string; locale: "km" | "en" }; workspaces: { id: string; name: string; role: "owner" | "admin" | "staff"; is_demo: boolean; onboarding: { step: number; done?: boolean } }[] }
interface S { ready: boolean; signedIn: boolean; me: Me | null; error: string | null; recovery: boolean; reload: () => Promise<Me | null>; signOut: () => Promise<void>; endRecovery: () => void }
const Ctx = createContext<S>(null as never); export const useSession = () => useContext(Ctx);
export function Session({ children }: { children: ReactNode }) {
  const [uid, setUid] = useState<string | null | undefined>(supabase || D1 ? undefined : null), [me, setMe] = useState<Me | null>(null), [error, setError] = useState<string | null>(null), [recovery, setRecovery] = useState(false);
  const reload = async () => { try { const m = await call<Me>("GET", "/me"); setMe(m); if (D1) setUid(m.user_id); setError(null); return m; } catch (e) { if (D1 && (e as Error).message === "sign_in_required") setUid(null); else { setError((e as Error).message); if (D1) setUid((x) => x ?? "unknown"); } return null; } };
  useEffect(() => { if (D1) void reload(); if (!supabase) return; const { data } = supabase.auth.onAuthStateChange((ev, s) => { if (ev === "PASSWORD_RECOVERY") setRecovery(true); setUid(s?.user.id ?? null); }); return () => data.subscription.unsubscribe(); }, []);
  useEffect(() => { if (D1) return; if (uid) setTimeout(() => void reload(), 0); else setMe(null); }, [uid]);
  const v = useMemo<S>(() => ({ ready: uid !== undefined && (!uid || !!me || !!error), signedIn: !!uid, me, error, recovery, reload, endRecovery: () => setRecovery(false),
    signOut: async () => { if (D1) { await call("POST", "/auth/logout").catch(() => {}); setUid(null); } await supabase?.auth.signOut(); for (const k of Object.keys(localStorage)) if (k.startsWith("tob.draft.") || k === "tob.ws") localStorage.removeItem(k); setMe(null); } }), [uid, me, error, recovery]);
  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}
