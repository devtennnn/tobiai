import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { App, Env } from "./index.ts";
import { b64, randomToken, sha256 } from "../../api/src/crypto.ts";
import { fail, now } from "./channel.ts";
import { limited } from "./draft.ts";
import { COOKIE, ipKey, parse, signIn } from "./session.ts";

type C = Context<App>;
// Workers without fetch_redirect_error require manual. Each provider call rejects non-2xx responses.
const providers = (e: Env) => ({
  email: !!(e.RESEND_API_KEY && e.AUTH_EMAIL_FROM),
  google: !!(e.GOOGLE_CLIENT_ID?.trim() && e.GOOGLE_CLIENT_SECRET?.trim())
});
const schema = [
  "CREATE TABLE IF NOT EXISTS identities(provider TEXT, subject TEXT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, address TEXT NOT NULL, PRIMARY KEY(provider,subject), UNIQUE(user_id,provider))",
  "CREATE TABLE IF NOT EXISTS auth_challenges(id TEXT PRIMARY KEY, target TEXT NOT NULL, proof TEXT NOT NULL, session TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS challenge_expiry ON auth_challenges(expires)"
];
const ready = new WeakSet<D1Database>();
async function init(db: D1Database) {
  if (ready.has(db)) return;
  await db.batch(schema.map(sql => db.prepare(sql)));
  ready.add(db);
}
async function session(c:C) {
  const cookie = getCookie(c, COOKIE);
  if (!cookie) return "";
  const hash = await sha256(cookie);
  return await c.env.DB.prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?").bind(hash,now()).first() ? hash : "";
}
async function binding(c:C) {
  const { link } = await parse(c,z.object({link:z.boolean()}));
  const current = await session(c);
  if (!!current !== link) return fail("session_changed",403);
  return current;
}
async function finish(c:C, provider:string, subject:string, address:string, bound:string) {
  const db = c.env.DB;
  const owner = await db.prepare("SELECT user_id FROM identities WHERE provider=? AND subject=?").bind(provider,subject).first<string>("user_id");
  const insert = (id:string) => db.prepare("INSERT INTO identities VALUES (?,?,?,?)").bind(provider,subject,id,address);
  if (bound) {
    const uid = await db.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?").bind(bound,now()).first<string>("user_id");
    if (!uid) return fail("session_changed",403);
    if (uid === owner) return;
    if (owner) return fail("identity_used",409);
    await insert(uid).run();
    return;
  }
  // Never silently merge accounts by a matching email address.
  if (owner) return signIn(c,owner);
  if (await db.prepare("SELECT 1 FROM identities WHERE address=?").bind(address).first()) return fail("link_first",409);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO users(id,key_hash,display_name,created_at) VALUES (?,?,?,?)").bind(id,await sha256(randomToken()),address.split("@")[0]!.slice(0,60),now()),
    insert(id)
  ]);
  await signIn(c,id);
}
const auth = new Hono<App>();
auth.get("/providers", c=>c.json(providers(c.env)));
export async function methods(c:C) {
  await init(c.env.DB);
  return c.json((await c.env.DB.prepare("SELECT provider,address FROM identities WHERE user_id=?").bind(c.var.user).all()).results);
}
async function challenge(c:C,id:string,target:string,proof:string,bound:string) {
  const db=c.env.DB;
  await init(db);
  await db.batch([
    db.prepare("DELETE FROM auth_challenges WHERE expires<=?").bind(Date.now()),
    db.prepare("INSERT INTO auth_challenges VALUES (?,?,?,?,?,0)").bind(await sha256(id),target,proof,bound,Date.now()+600000)
  ]);
}
const mailCookie="__Host-tob_mail", googleCookie="__Host-tob_google";
const options={secure:true,httpOnly:true,path:"/",maxAge:600,sameSite:"Lax" as const};
const email=z.string().trim().max(254).email().toLowerCase();
auth.post("/email/start",async c=>{
  if(!providers(c.env).email) return fail("email_off",503);
  const {address,link}=await parse(c,z.object({address:email,link:z.boolean()}));
  const bound=await session(c);
  if (!!bound!==link) return fail("session_changed",403);
  const db=c.env.DB, digest=await sha256(address);
  if(await limited(db,"mail-ip:"+await ipKey(c),12,3600) || await limited(db,"mail:"+digest,5,3600) || await limited(db,"mail-minute:"+digest,1,60) || await limited(db,"mail-global",300,3600)) return fail("rate_limited",429);
  const id=randomToken(), code=String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1000000).padStart(6,"0");
  const prior=getCookie(c,mailCookie);
  if(prior) await db.prepare("DELETE FROM auth_challenges WHERE id=?").bind(await sha256(prior)).run();
  await challenge(c,id,address,await sha256(id+code),bound);
  const sent=await fetch("https://api.resend.com/emails",{
    method:"POST", headers:{Authorization:"Bearer "+c.env.RESEND_API_KEY,"Content-Type":"application/json"},
    signal:AbortSignal.timeout(10000),redirect:"manual",
    body:JSON.stringify({from:c.env.AUTH_EMAIL_FROM,to:[address],subject:"TOB AI · លេខកូដបញ្ជាក់ / Verification code",text:code+"\n\nលេខកូដនេះមានសុពលភាព ១០ នាទី។ កុំផ្ញើវាទៅអ្នកដទៃ។\nYour TOB AI verification code expires in 10 minutes. Never share it. If you did not request this, ignore this email."})
  }).catch(()=>null);
  if(!sent?.ok) return fail("mail_failed",502);
  setCookie(c,mailCookie,id,options);
  return c.json({ok:true});
});
auth.post("/email/verify",async c=>{
  const {code,address}=await parse(c,z.object({code:z.string().regex(/^\d{6}$/),address:email}));
  const id=getCookie(c,mailCookie);
  if(!id || !providers(c.env).email) return fail("invalid_code",400);
  const db=c.env.DB, key=await sha256(id), bound=await session(c);
  const [,result]=await db.batch([
    db.prepare("UPDATE auth_challenges SET attempts=attempts+1 WHERE id=? AND attempts<=5").bind(key),
    db.prepare("DELETE FROM auth_challenges WHERE id=? AND target=? AND proof=? AND session=? AND attempts<=5 AND expires>? RETURNING target").bind(key,address,await sha256(id+code),bound,Date.now())
  ]);
  if(!result!.results.length) return fail("invalid_code",400);
  deleteCookie(c,mailCookie,{path:"/",secure:true});
  await finish(c,"email",address,address,bound);
  return c.json({ok:true});
});
const redirect=(c:C)=>new URL("/api/auth/google/callback",c.req.url).href;
auth.post("/google/start",async c=>{
  if(!providers(c.env).google) return fail("google_off",503);
  const bound=await binding(c);
  if(await limited(c.env.DB,"google:"+await ipKey(c),30,3600)) return fail("rate_limited",429);
  const verifier=randomToken(), state=randomToken();
  const hash=b64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  await challenge(c,state,"google",await sha256(verifier),bound);
  setCookie(c,googleCookie,verifier,options);
  const params=new URLSearchParams({client_id:c.env.GOOGLE_CLIENT_ID!.trim(),redirect_uri:redirect(c),response_type:"code",scope:"openid email",state,code_challenge:hash,code_challenge_method:"S256",prompt:"select_account"});
  return c.json({url:"https://accounts.google.com/o/oauth2/v2/auth?"+params});
});
auth.get("/google/callback",async c=>{
  c.header("Referrer-Policy","no-referrer");
  let back="/login", stage="storage";
  // Only use fixed, non-sensitive reasons. Never log provider payloads or query strings.
  const reject=(reason:string)=>{
    console.warn(JSON.stringify({event:"google_callback",reason}));
    return c.redirect(back+"?google="+reason);
  };
  const verifier=getCookie(c,googleCookie), {code,state}=c.req.query();
  if(!providers(c.env).google) return reject("google_off");
  if(!verifier) return reject("browser_cookie");
  if(!state) return reject("expired_state");
  try {
    const row=await c.env.DB.prepare("DELETE FROM auth_challenges WHERE id=? AND target='google' AND proof=? AND expires>? RETURNING session").bind(await sha256(state),await sha256(verifier),Date.now()).first<{session:string}>();
    if(!row) return reject("expired_state");
    deleteCookie(c,googleCookie,{path:"/",secure:true});
    back=row.session?"/app/settings":"/login";
    if(!code) return c.redirect(back+"?google=cancel");

    stage="exchange";
    const body=new URLSearchParams({
      client_id:c.env.GOOGLE_CLIENT_ID!.trim(),client_secret:c.env.GOOGLE_CLIENT_SECRET!.trim(),
      redirect_uri:redirect(c),grant_type:"authorization_code",code,code_verifier:verifier
    });
    const res=await fetch("https://oauth2.googleapis.com/token",{
      method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),
      headers:{"Content-Type":"application/x-www-form-urlencoded",Accept:"application/json"},
      body:body.toString()
    });
    if(!res.ok){
      const result=await res.json<{error?:string}>().catch(()=>null);
      switch(result?.error){
        case "invalid_client":case "unauthorized_client":return reject("client_config");
        case "invalid_grant":return reject("grant");
        case "redirect_uri_mismatch":return reject("redirect_config");
        default:return reject("exchange");
      }
    }
    const token=z.object({access_token:z.string().min(1)}).parse(await res.json());
    stage="profile";
    const user=await fetch("https://openidconnect.googleapis.com/v1/userinfo",{headers:{Authorization:"Bearer "+token.access_token},redirect:"manual",signal:AbortSignal.timeout(15000)});
    if(!user.ok) return reject(stage);
    const info=z.object({sub:z.string().min(1),email,email_verified:z.boolean()}).parse(await user.json());
    if(!info.email_verified) return reject("unverified");
    stage="storage";
    await finish(c,"google",info.sub,info.email,row.session);
    return c.redirect(row.session?back+"?google=linked":"/app");
  } catch(e) {
    const reason=(e as {code?:string})?.code;
    if(reason==="link_first"||reason==="identity_used"||reason==="session_changed") return reject(reason);
    return reject(stage);
  }
});
export default auth;
