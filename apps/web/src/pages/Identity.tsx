import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { call } from "../lib/api.ts";
import { useI18n } from "../lib/i18n.tsx";
import { Channel, LangSwitch, Robot } from "../ui.tsx";
import { FacebookLogin } from "./Facebook.tsx";
import "./identity.css";

function GoogleMark() {
  return <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.92 3.27-4.75 3.27-8.09Z"/>
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76C14.73 18.24 13.46 18.63 12 18.63a6.6 6.6 0 0 1-6.16-4.56H2.15v2.84A11 11 0 0 0 12 23Z"/>
    <path fill="#FBBC05" d="M5.84 14.07a6.6 6.6 0 0 1 0-4.14V7.09H2.15a11 11 0 0 0 0 9.82Z"/>
    <path fill="#EA4335" d="M12 5.37c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.54 10.54 0 0 0 12 1a11 11 0 0 0-9.85 6.09l3.69 2.84A6.6 6.6 0 0 1 12 5.37Z"/>
  </svg>;
}
export function Gate({children}:{children:ReactNode}) {
  const {t}=useI18n();
  return <main className="gate">
    <section className="sky" aria-hidden="true">
      <div className="orbit"><Robot/><Channel p="telegram"/><Channel p="messenger"/><i>✦</i><i>✦</i><span>•••</span></div>
      <h2>{t("គ្រប់សារ នៅកន្លែងតែមួយ","Every chat in one place")}</h2>
      <p>{t("គ្រប់គ្រងសារ Messenger និង Telegram ជាមួយ TOB AI","Manage Messenger and Telegram together with TOB AI")}</p>
    </section>
    <section className="gate-main">
      <header><Link className="wordmark" to="/"><img src="/robot.svg" width="38" alt=""/><span>TOB <b>AI</b></span></Link><LangSwitch/></header>
      <div className="gate-body">{children}</div>
      <footer><Link to="/privacy">{t("ឯកជនភាព","Privacy")}</Link> · <Link to="/terms">{t("លក្ខខណ្ឌ","Terms")}</Link> · <Link to="/demo">{t("សាកល្បង","Try demo")}</Link></footer>
    </section>
  </main>;
}
export function Identity({link=false,join=false,legacy}:{link?:boolean;join?:boolean;legacy?:ReactNode}) {
  const {t}=useI18n();
  const [available,setAvailable]=useState<{email:boolean;google:boolean}>();
  const [linked,setLinked]=useState<Record<string,string>>({});
  const [address,setAddress]=useState(""), [code,setCode]=useState(""), [sent,setSent]=useState(false);
  const [busy,setBusy]=useState(false), [legacyOpen,setLegacy]=useState(false);
  const [error,setError]=useState(()=>new URLSearchParams(location.search).get("google")||"");
  useEffect(()=>{
    call("GET","/auth/providers").then(setAvailable).catch(()=>setError("network"));
    if(link) call("GET","/me/identities").then(rows=>setLinked(Object.fromEntries(rows.map((r:{provider:string;address:string})=>[r.provider,r.address])))).catch(()=>setError("network"));
  },[link]);
  const messages:Record<string,string>={
    google_off:t("មិនទាន់កំណត់ Google Login រួចរាល់។","Google sign-in is not configured."),
    browser_cookie:t("សូមបើក Cookies ហើយសាកម្ដងទៀតក្នុង Browser ដដែល។","Allow cookies and retry in the same browser."),
    expired_state:t("សំណើផុតកំណត់។ សូមបើកតែផ្ទាំងមួយ រួចសាកម្ដងទៀត។","This request expired. Retry in one tab."),
    client_config:t("Google មិនទទួលស្គាល់ការកំណត់កម្មវិធី។ សូមទាក់ទងអ្នកគ្រប់គ្រង។","Google rejected the app credentials. Contact support."),
    grant:t("កូដ Google មិនមានសុពលភាព។ សូមចាប់ផ្ដើមម្ដងទៀត។","Google rejected the sign-in code. Start again."),
    redirect_config:t("អាសយដ្ឋានត្រឡប់ពី Google មិនត្រូវគ្នា។","Google redirect address mismatch. Contact support."),
    exchange:t("មិនអាចប្ដូរកូដចូលគណនីជាមួយ Google បាន។","Could not exchange the sign-in code with Google."),
    profile:t("មិនអាចទទួលព័ត៌មានគណនីពី Google បាន។","Could not retrieve your Google account details."),
    unverified:t("សូមប្រើអ៊ីមែលដែល Google បានផ្ទៀងផ្ទាត់។","Use a Google account with a verified email."),
    storage:t("រក្សាទុកការចូលគណនីមិនបាន។ សូមទាក់ទងអ្នកគ្រប់គ្រង។","Could not save your sign-in. Contact support."),
    invalid_code:t("កូដខុស ឬផុតកំណត់។ សូមពិនិត្យ ឬស្នើកូដថ្មី។","Incorrect or expired code. Check it or request another."),
    rate_limited:t("សូមរង់ចាំបន្តិច រួចសាកម្តងទៀត។","Too many requests. Please wait before retrying."),
    mail_failed:t("ផ្ញើកូដមិនបាន។ សូមសាកម្តងទៀត។","Email delivery failed. Please try again."),
    identity_used:t("បានភ្ជាប់ទៅគណនីផ្សេងរួចហើយ។","Already linked to another account."),
    link_first:t("សូមចូលតាមវិធីដើម រួចភ្ជាប់វិធីថ្មីនៅការកំណត់។","Sign in using your original method, then link this one in Settings."),
    cancel:t("បានបោះបង់ការចូលដោយ Google។","Google sign-in canceled."),
    linked:t("បានភ្ជាប់គណនី។","Account linked."),
    session_changed:t("សូមផ្ទុកទំព័រឡើងវិញ។","Your session changed. Reload this page.")
  };
  async function run(task:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setError("");
    try{await task()}catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  function send(){
    return run(async()=>{
      if(sent){
        await call("POST","/auth/email/verify",{address,code});
        if(!link){location.replace("/app");return}
        setLinked(v=>({...v,email:address}));setSent(false);setError("linked");
      }else{
        await call("POST","/auth/email/start",{address,link});setSent(true);setCode("");
      }
    });
  }
  const waiting = !link && available && !available.email && !available.google;
  const off=t("មិនទាន់បើក","Unavailable");
  return <div className={link?"card methods":"methods"}>
    {link?<h2>{t("វិធីចូលគណនី","Sign-in methods")}</h2>:<>
      <h1>{sent?t("ពិនិត្យអ៊ីមែល","Check your email"):join?t("បង្កើតគណនី","Create your account"):t("ស្វាគមន៍ការត្រឡប់មកវិញ","Welcome back")}</h1>
      {!sent&&<p className="muted">{t("បន្តទៅកាន់ប្រអប់សាររបស់អ្នក","Continue to your TOB AI inbox")}</p>}
    </>}
    {error&&<div className={"notice "+(error==="linked"?"good":"bad")} role="status">{messages[error]||t("មិនអាចបន្តបានទេ។ សូមសាកម្ដងទៀត។","Could not continue. Please try again.")}</div>}
    {!legacyOpen&&<>
      {waiting&&<div className="id-primary"><FacebookLogin/></div>}
      {linked.email?<p>✓ Email · {linked.email}</p>:waiting?<div className="id-or">{t("កំពុងរៀបចំ","Coming soon")}</div>:<form onSubmit={e=>{e.preventDefault();void send()}}>
        {sent?<><p>{t("យើងបានផ្ញើកូដ ៦ ខ្ទង់ទៅ","We sent a 6-digit code to")} <strong>{address}</strong> · {t("ផុតកំណត់ក្នុង ១០ នាទី","Expires in 10 minutes")}</p>
          <input aria-label={t("លេខកូដ","Code")} autoFocus required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="000000" value={code} onChange={e=>setCode(e.target.value)}/></>:
          <label>{t("អ៊ីមែល","Email address")}<input type="email" name="email" autoComplete="email" placeholder="you@example.com" required maxLength={254} value={address} onChange={e=>setAddress(e.target.value)} disabled={!available?.email}/></label>}
        <button className="btn block" disabled={busy||!available?.email}>{busy?"…":sent?t("បញ្ជាក់កូដ","Verify code"):t("បន្តដោយអ៊ីមែល","Continue with email")} {available?.email===false?" · "+off:" →"}</button>
        {sent&&<button type="button" className="plain-id" disabled={busy} onClick={()=>{setSent(false);setError("")}}>{t("ប្ដូរអ៊ីមែល ឬស្នើកូដថ្មី","Change email or request another code")}</button>}
      </form>}
      {!sent&&<>
        {!link&&!waiting&&<div className="id-or">{t("ឬ","or")}</div>}
        {linked.google?<p>✓ Google · {linked.google}</p>:<button className="btn block social-id" disabled={busy||!available?.google} onClick={()=>void run(async()=>{
          const {url}=await call("POST","/auth/google/start",{link});
          if(new URL(url).origin!=="https://accounts.google.com")throw Error();
          location.assign(url);
        })}><GoogleMark/>{link?t("ភ្ជាប់ Google","Link Google"):t("ចូលដោយ Google","Continue with Google")}{!waiting&&available?.google===false?" · "+off:""}</button>}
        {waiting&&<button className="btn block social-id" disabled>✉　{t("ចូលដោយអ៊ីមែល","Continue with email")}</button>}
        {!link&&!waiting&&<FacebookLogin/>}
      </>}
    </>}
    {legacyOpen&&legacy}
    {!link&&!sent&&<>
      {(!join||!available?.email&&!available?.google)&&<button className="plain-id" onClick={()=>{setLegacy(!legacyOpen);setError("")}}>{legacyOpen?t("ត្រឡប់","Back"):join?t("បង្កើតគណនីដោយប្រើសោ TOB","Create with a TOB key"):t("ចូលដោយប្រើសោ TOB ចាស់","Use an existing TOB key")}</button>}
      <div className="id-switch">{join?t("មានគណនីរួចហើយ?","Already registered?"):t("មិនទាន់មានគណនី?","New to TOB AI?")} <Link to={join?"/login":"/signup"}>{join?t("ចូលគណនី","Sign in"):t("បង្កើតគណនី","Create an account")}</Link></div>
    </>}
  </div>
}
