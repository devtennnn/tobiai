import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker, { type Env } from "../../apps/beta/src/index.ts";
const B="https://example.test";
let env:Env,stop:()=>Promise<void>,ip=0,otp="",verified=true;
beforeAll(async()=>{
  const p=await getPlatformProxy<Env>({configPath:"apps/beta/wrangler.jsonc",persist:false});
  stop=p.dispose;
  env={DB:p.env.DB,GOOGLE_CLIENT_ID:"app",GOOGLE_CLIENT_SECRET:"secret",RESEND_API_KEY:"mock",AUTH_EMAIL_FROM:"tob@example.test"};
  for (const f of readdirSync("apps/beta/migrations").sort()) await env.DB.batch(readFileSync(`apps/beta/migrations/${f}`, "utf8").replace(/^--.*$/gm, "").split(/;\s*$/m).map((x) => x.trim()).filter(Boolean).map((x) => env.DB.prepare(x)));

  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    if(init.redirect!=="manual") throw Error("Provider calls must disable redirects using the supported Worker mode");
    if(url==="https://api.resend.com/emails"){
      otp=JSON.parse(String(init.body)).text.slice(0,6);
      return Response.json({id:"mock"});
    }
    if(url==="https://oauth2.googleapis.com/token"){
      const form=new URLSearchParams(String(init.body));
      if(new Headers(init.headers).get("content-type")!=="application/x-www-form-urlencoded" || form.get("client_secret")!=="secret") throw Error();
      if(form.get("code")==="denied") return Response.json({error:"invalid_client",error_description:"private"},{status:401});
      return Response.json({access_token:form.get("code")==="pilot"?"pilot":"access"});
    }
    if(url==="https://openidconnect.googleapis.com/v1/userinfo" && new Headers(init.headers).get("Authorization")==="Bearer pilot")return Response.json({sub:"pilot",email:"pilot@example.com",email_verified:true});
    if(url==="https://openidconnect.googleapis.com/v1/userinfo")return Response.json({sub:"google1",email:"g@example.com",email_verified:verified});
    throw Error();
  });
},60000);
afterAll(async()=>{vi.unstubAllGlobals();await stop?.()});
function browser() {
  const jar = new Map<string, string>(), addr = `10.0.0.${++ip}`; const go = async (method: string, path: string, body?: unknown) => {
    const r = await worker.fetch!(new Request(B + path, { method, redirect: "manual", headers: { origin: B, "cf-connecting-ip": addr, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }) as never, env, { waitUntil: () => {} } as never);
    for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(";")[0]!.split("="); if (/max-age=0/i.test(c)) jar.delete(k!); else jar.set(k!, v.join("=")); } return { s: r.status, to: r.headers.get("location"), j: (await r.clone().json().catch(() => null)) as any, raw: r }; };
  const api = (m: string, p: string, b?: unknown) => go(m, `/api${p}`, b); return { jar, go, api, back: (url: string, q = "code=ok") => go("GET", `/api/auth/facebook/callback?state=${new URL(url).searchParams.get("state")}&${q}`) };
}
it("binds a single-use code to the browser, and links to the existing user",async()=>{
  const a=browser(), stranger=browser(),address="user@example.com";
  await a.api("POST","/auth/signup",{name:"Owner"});
  const uid=(await a.api("GET","/me")).j.user_id;
  expect(uid).toBeTruthy();
  expect((await a.api("POST","/auth/email/start",{address,link:true})).s).toBe(200);
  const verify=(b:ReturnType<typeof browser>)=>b.api("POST","/auth/email/verify",{address,code:otp});
  expect((await verify(stranger)).s).toBe(400);
  const id=a.jar.get("__Host-tob_mail")!;
  expect((await verify(a)).s).toBe(200);
  a.jar.set("__Host-tob_mail",id);
  expect((await verify(a)).s).toBe(400);
  await env.DB.prepare("DELETE FROM rate_limits").run();
  await stranger.api("POST","/auth/email/start",{address,link:false});
  expect((await verify(stranger)).s).toBe(200);
  expect((await stranger.api("GET","/me")).j.user_id).toBe(uid);
});
it("rejects expired and exhausted challenges",async()=>{
  for(const address of ["expired@example.com","attempts@example.com"]){
    const a=browser();
    await a.api("POST","/auth/email/start",{address,link:false});
    const verify=(code:string)=>a.api("POST","/auth/email/verify",{address,code});
    if(address.startsWith("expired")) await env.DB.prepare("UPDATE auth_challenges SET expires=0").run();
    else for(let i=0;i<5;i++) expect((await verify(otp==="000000"?"111111":"000000")).s).toBe(400);
    expect((await verify(otp)).s).toBe(400);
  }
});
it("requires browser-bound Google state and verified account, prevents replay",async()=>{
  const a=browser(),b=browser();
  async function begin(){
    const start=await a.api("POST","/auth/google/start",{link:false});
    const url=new URL(start.j.url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("client_secret")).toBe(false);
    return "/auth/google/callback?code=mock&state="+url.searchParams.get("state");
  }
  verified=false;
  expect((await a.api("GET",await begin())).to).toContain("unverified");
  verified=true;
  const path=await begin();
  expect((await b.api("GET",path)).to).toContain("browser_cookie");
  expect((await a.api("GET",path)).to).toBe("/app");
  expect((await a.api("GET",path)).to).toContain("browser_cookie");
  expect((await a.api("GET","/me/identities")).j).toEqual([{provider:"google",address:"g@example.com"}]);
  await b.api("POST","/auth/email/start",{address:"g@example.com",link:false});
  expect((await b.api("POST","/auth/email/verify",{address:"g@example.com",code:otp})).j.error).toBe("link_first");
});
it("reports safe exchange errors and preserves the original account across Google linking",async()=>{
  const a=browser();
  await a.api("POST","/auth/signup",{name:"Pilot"});
  const uid=(await a.api("GET","/me")).j.user_id;
  async function callback(code:string, link:boolean){
    const start=await a.api("POST","/auth/google/start",{link});
    const state=new URL(start.j.url).searchParams.get("state");
    return (await a.api("GET","/auth/google/callback?code="+code+"&state="+state)).to;
  }
  expect(await callback("denied",true)).toBe("/app/settings?google=client_config");
  expect((await a.api("GET","/me/identities")).j).toEqual([]);
  expect(await callback("pilot",true)).toBe("/app/settings?google=linked");
  await a.api("POST","/auth/logout");
  expect(await callback("pilot",false)).toBe("/app");
  expect((await a.api("GET","/me")).j.user_id).toBe(uid);
});
