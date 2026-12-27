import { Hono } from "hono";
import { z } from "zod";
import { InviteInput, WorkspaceCreate, WorkspaceUpdate } from "@tob/shared";
import { HttpError } from "../env.ts";
import { body, found, isPlatformAdmin, limit, member, requireUser, uuidParam, type AppEnv, type C } from "../http.ts";
import { asUser, audit } from "../db.ts";
import { randomToken, sha256 } from "../crypto.ts";
import { getPlan, planActive, usageCount } from "../quota.ts";

export const workspace = new Hono<AppEnv>();
workspace.get("/public/config", async (c) => {
  const { sql } = c.var.ctx, plans = await sql`select code, name, price_usd_cents, ai_replies, channel_rule, channels_per_provider, seats, sort from plans where is_public order by sort`;
  const settings = await sql`select key, value from platform_settings where is_public`;
  return c.json({ plans, settings: Object.fromEntries(settings.map((s) => [s.key, s.value])) });
});
workspace.get("/public/deletion/:code", async (c) => c.json(found((await c.var.ctx.sql`select status, completed_at from deletion_requests where code = ${c.req.param("code").slice(0, 40)}`)[0])));

workspace.use("*", async (c, next) => (c.req.path.startsWith("/api/public/") || c.req.path === "/api/oauth/meta/callback" ? next() : requireUser(c, next)));
workspace.get("/me", async (c) => {
  const r = await asUser(c.var.ctx.sql, c.var.userId, async (tx) => ({
    profile: (await tx`select display_name, locale from profiles where user_id = ${c.var.userId}`)[0] ?? { display_name: "", locale: "km" },
    workspaces: await tx`select w.id, w.name, w.is_demo, w.onboarding, m.role from workspaces w join memberships m on m.workspace_id = w.id and m.user_id = ${c.var.userId} order by w.created_at`,
  }));
  return c.json({ user_id: c.var.userId, email: c.var.email, platform_admin: isPlatformAdmin(c), ...r });
});
workspace.patch("/me", async (c) => { const b = await body(c, z.object({ display_name: z.string().trim().max(120).optional(), locale: z.enum(["km", "en"]).optional() })); await c.var.ctx.sql`insert into profiles(user_id, display_name, locale) values (${c.var.userId}, ${b.display_name ?? ""}, ${b.locale ?? "km"}) on conflict (user_id) do update set display_name = coalesce(${b.display_name ?? null}, profiles.display_name), locale = coalesce(${b.locale ?? null}, profiles.locale)`; return c.json({ ok: true }); });
workspace.post("/workspaces", async (c) => {
  await limit(c, "workspace", 5, 86400); const b = await body(c, WorkspaceCreate), uid = c.var.userId;
  const id = await c.var.ctx.sql.begin(async (tx) => {
    const [w] = await tx<{ id: string }[]>`insert into workspaces(name, business_type, phone, address, email, onboarding) values (${b.name}, ${b.business_type}, ${b.phone}, ${b.address}, ${b.email ?? null}, '{"step":2}') returning id`;
    await tx`insert into memberships(workspace_id, user_id, role) values (${w!.id}, ${uid}, 'owner')`;
    await tx`insert into agent_settings(workspace_id) values (${w!.id})`; // copilot by default
    const [t] = await tx`insert into trial_claims(user_id, workspace_id) values (${uid}, ${w!.id}) on conflict do nothing returning user_id`; // one trial per owner, ever
    await tx`insert into subscriptions(workspace_id, plan_code, status, period_end) values (${w!.id}, 'trial', ${t ? "trialing" : "inactive"}, now() + ${t ? "7 days" : "0 days"}::interval)`;
    await audit(tx, w!.id, uid, "workspace.created"); return w!.id;
  });
  return c.json({ id }, 201);
});
workspace.get("/w/:ws", member(), async (c) => {
  const w = await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select * from workspaces where id = ${c.var.ws}`); return c.json({ ...found(w[0]), role: c.var.role });
});
workspace.patch("/w/:ws", member("admin"), async (c) => {
  const b = await body(c, WorkspaceUpdate), { sql } = c.var.ctx, { onboarding, ...rest } = b;
  const set = { ...Object.fromEntries(Object.entries(rest).filter(([k, v]) => v !== undefined && k in b)), ...(onboarding ? { onboarding: sql.json(onboarding) } : {}), updated_at: new Date() } as Record<string, unknown>;
  await sql`update workspaces set ${sql(set as never)} where id = ${c.var.ws}`; await audit(sql, c.var.ws, c.var.userId, "workspace.updated", null, { fields: Object.keys(set) }); return c.json({ ok: true });
});
workspace.post("/w/:ws/deletion", member("owner"), async (c) => {
  const b = await body(c, z.object({ confirm_name: z.string().max(120), cancel: z.boolean().default(false) })), { sql } = c.var.ctx;
  if (!b.cancel) { const [w] = await sql`select name from workspaces where id = ${c.var.ws}`; if (w!.name !== b.confirm_name) throw new HttpError(422, "name_mismatch"); }
  await sql`update workspaces set deletion_requested_at = ${b.cancel ? null : new Date()} where id = ${c.var.ws}`; await audit(sql, c.var.ws, c.var.userId, b.cancel ? "workspace.deletion_cancelled" : "workspace.deletion_requested"); return c.json({ ok: true });
});

workspace.get("/w/:ws/members", member(), async (c) => {
  const members = await c.var.ctx.sql`select m.user_id, m.role, p.display_name, u.email from memberships m left join profiles p on p.user_id = m.user_id join auth.users u on u.id = m.user_id where m.workspace_id = ${c.var.ws} order by m.role, m.created_at`;
  const invitations = c.var.role === "staff" ? [] : await c.var.ctx.sql`select id, email, role, expires_at from invitations where workspace_id = ${c.var.ws} and accepted_at is null and revoked_at is null and expires_at > now()`;
  return c.json({ members: c.var.role === "staff" ? members.map(({ email: _, ...m }) => m) : members, invitations });
});
workspace.post("/w/:ws/invitations", member("admin"), async (c) => {
  await limit(c, "invite", 20, 86400); const b = await body(c, InviteInput), token = randomToken(), ws = c.var.ws;
  if (b.role === "admin" && c.var.role !== "owner") throw new HttpError(403, "role_required");
  const id = await c.var.ctx.sql.begin(async (tx) => {
    await seat(tx as never, ws, 1);
    const [r] = await tx<{ id: string }[]>`insert into invitations(workspace_id, email, role, token_hash, invited_by, expires_at) values (${ws}, ${b.email}, ${b.role}, ${await sha256(token)}, ${c.var.userId}, now() + interval '7 days') returning id`;
    await audit(tx, ws, c.var.userId, "member.invited", r!.id, { role: b.role }); return r!.id;
  });
  return c.json({ id, url: `${c.env.APP_ORIGIN}/invite/${token}` }, 201); // shown once; share it yourself, no email is sent
});
async function seat(tx: Parameters<Parameters<AppEnv["Variables"]["ctx"]["sql"]["begin"]>[1]>[0], ws: string, extra: number) {
  await tx`select 1 from subscriptions where workspace_id = ${ws} for update`; const p = await getPlan(tx, ws); if (!planActive(p)) throw new HttpError(409, "plan_expired");
  const [n] = await tx<{ n: number }[]>`select (select count(*) from memberships where workspace_id = ${ws})::int + (select count(*) from invitations where workspace_id = ${ws} and accepted_at is null and revoked_at is null and expires_at > now())::int n`;
  if (n!.n + extra > p.seats) throw new HttpError(409, "seat_limit");
}
workspace.post("/invitations/accept", async (c) => {
  await limit(c, "accept", 20, 3600); const b = await body(c, z.object({ token: z.string().max(100) })), { sql } = c.var.ctx, uid = c.var.userId;
  const ws = await sql.begin(async (tx) => {
    const [i] = await tx<{ id: string; workspace_id: string; email: string; role: string }[]>`select * from invitations where token_hash = ${await sha256(b.token)} and accepted_at is null and revoked_at is null and expires_at > now() for update`;
    if (!i) throw new HttpError(404, "invitation_invalid"); if (i.email !== c.var.email) throw new HttpError(403, "invitation_other_email");
    await seat(tx as never, i.workspace_id, 0);
    await tx`insert into memberships(workspace_id, user_id, role) values (${i.workspace_id}, ${uid}, ${i.role}) on conflict do nothing`; await tx`update invitations set accepted_at = now() where id = ${i.id}`;
    await audit(tx, i.workspace_id, uid, "member.joined"); return i.workspace_id;
  });
  return c.json({ workspace_id: ws });
});
workspace.delete("/w/:ws/invitations/:id", member("admin"), async (c) => { await c.var.ctx.sql`update invitations set revoked_at = now() where id = ${uuidParam(c)} and workspace_id = ${c.var.ws}`; return c.json({ ok: true }); });
workspace.patch("/w/:ws/members/:id", member("owner"), async (c) => { const b = await body(c, z.object({ role: z.enum(["admin", "staff"]) })), id = uuidParam(c); found((await c.var.ctx.sql`update memberships set role = ${b.role} where workspace_id = ${c.var.ws} and user_id = ${id} and role <> 'owner' returning user_id`)[0]); await audit(c.var.ctx.sql, c.var.ws, c.var.userId, "member.role", id, b); return c.json({ ok: true }); });
workspace.delete("/w/:ws/members/:id", member("admin"), async (c) => {
  const id = uuidParam(c), { sql } = c.var.ctx; found((await sql`delete from memberships where workspace_id = ${c.var.ws} and user_id = ${id} and role <> 'owner' ${c.var.role === "owner" ? sql`` : sql`and role = 'staff'`} returning user_id`)[0]);
  await sql`update conversations set assigned_to = null where workspace_id = ${c.var.ws} and assigned_to = ${id}`; await audit(sql, c.var.ws, c.var.userId, "member.removed", id); return c.json({ ok: true });
});
workspace.get("/w/:ws/audit", member("admin"), async (c) => c.json({ events: await asUser(c.var.ctx.sql, c.var.userId, (tx) => tx`select id, actor_id, action, target, detail, created_at from audit_events where workspace_id = ${c.var.ws} order by created_at desc, id desc limit 100`) }));

// ── Billing: manual KHQR invoices. Only a platform admin can activate a plan. ─
const merchant = async (c: C) => (await c.var.ctx.sql<{ value: { merchant_name?: string; bank?: string; qr_payload?: string } }[]>`select value from platform_settings where key = 'khqr_merchant'`)[0]?.value;
const merchantReady = (m: Awaited<ReturnType<typeof merchant>>) => !!(m?.merchant_name && m.qr_payload);
workspace.get("/w/:ws/billing", member(), async (c) => {
  const { sql } = c.var.ctx, ws = c.var.ws, p = found(await getPlan(sql, ws)), day = new Date(Date.now() - 864e5), m = await merchant(c), ready = merchantReady(m);
  const [spend] = await sql<{ c: number; i: number; o: number; n: number }[]>`select coalesce(sum(cost_micros),0)::bigint c, coalesce(sum(input_tokens),0)::bigint i, coalesce(sum(output_tokens),0)::bigint o, count(*)::int n from ai_calls where workspace_id = ${ws} and created_at >= ${p.period_start}`;
  const live = await usageCount(sql, ws, "live", p.period_start);
  return c.json({ plan: p, active: planActive(p), usage: { live, live_limit: p.ai_replies, live_remaining: Math.max(0, p.ai_replies - live), draft_today: await usageCount(sql, ws, "draft", day), draft_limit: p.drafts_per_day, playground_today: await usageCount(sql, ws, "playground", day), playground_limit: p.playground_per_day }, measured: { calls: spend!.n, input_tokens: spend!.i, output_tokens: spend!.o, cost_micros: spend!.c },
    merchant_ready: ready, merchant: ready && c.var.role !== "staff" ? m : null, invoices: c.var.role === "staff" ? [] : await sql`select id, reference, plan_code, amount_usd_cents, status, review_note, created_at from invoices where workspace_id = ${ws} order by created_at desc limit 20` });
});
workspace.post("/w/:ws/invoices", member("owner"), async (c) => {
  const b = await body(c, z.object({ plan_code: z.string().max(40) })), { sql } = c.var.ctx; if (!merchantReady(await merchant(c))) throw new HttpError(503, "billing_pending");
  if ((await sql`select is_demo from workspaces where id = ${c.var.ws}`)[0]!.is_demo) throw new HttpError(403, "demo_workspace");
  const p = found((await sql<{ code: string; price_usd_cents: number }[]>`select code, price_usd_cents from plans where code = ${b.plan_code} and is_public`)[0]);
  const [i] = await sql`insert into invoices(workspace_id, reference, plan_code, amount_usd_cents, created_by) values (${c.var.ws}, ${`TOB-${randomToken(8).replace(/[^A-Za-z0-9]/g, "X").toUpperCase()}`}, ${p.code}, ${p.price_usd_cents}, ${c.var.userId}) on conflict do nothing returning id, reference, plan_code, amount_usd_cents, status, created_at`;
  if (!i) throw new HttpError(409, "invoice_open"); await audit(sql, c.var.ws, c.var.userId, "invoice.created", i.id); return c.json(i, 201);
});
workspace.post("/w/:ws/invoices/:id/:act{submit|cancel}", member("owner"), async (c) => {
  const submit = c.req.param("act") === "submit", { sql } = c.var.ctx; // "I have paid" only asks for a review
  found((await sql`update invoices set status = ${submit ? "submitted" : "cancelled"} where id = ${uuidParam(c)} and workspace_id = ${c.var.ws} and status in ${sql(submit ? ["awaiting_payment"] : ["awaiting_payment", "submitted"])} returning id`)[0]);
  await audit(sql, c.var.ws, c.var.userId, `invoice.${submit ? "submitted" : "cancelled"}`, uuidParam(c)); return c.json({ ok: true });
});

const platform = (c: C) => { if (!isPlatformAdmin(c)) throw new HttpError(404, "not_found"); };
workspace.get("/platform/overview", async (c) => { platform(c); const { sql } = c.var.ctx; return c.json({ invoices: await sql`select i.*, w.name workspace_name from invoices i join workspaces w on w.id = i.workspace_id where i.status in ('submitted','awaiting_payment') order by i.created_at`, settings: await sql`select key, value, is_public from platform_settings order by key`, plans: await sql`select * from plans order by sort`, dead_jobs: await sql`select seq, kind, workspace_id, attempts, last_error, finished_at from job_outbox where status = 'dead' order by seq desc limit 50` }); });
workspace.post("/platform/invoices/:id/review", async (c) => {
  platform(c); const b = await body(c, z.object({ approve: z.boolean(), bank_reference: z.string().trim().max(100).optional(), note: z.string().max(500).optional() })); if (b.approve && !b.bank_reference) throw new HttpError(422, "bank_reference_required");
  const id = uuidParam(c), uid = c.var.userId;
  try {
    return c.json(await c.var.ctx.sql.begin(async (tx) => {
      const i = found((await tx<{ workspace_id: string; plan_code: string; status: string }[]>`select workspace_id, plan_code, status from invoices where id = ${id} for update`)[0]);
      if (i.status === "approved" && b.approve) return { ok: true, already: true }; // idempotent: never extends twice
      if (!["submitted", "awaiting_payment"].includes(i.status)) throw new HttpError(409, "invalid_transition");
      await tx`update invoices set status = ${b.approve ? "approved" : "rejected"}, bank_reference = ${b.approve ? b.bank_reference! : null}, reviewed_by = ${uid}, reviewed_at = now(), review_note = ${b.note ?? null} where id = ${id}`;
      if (b.approve) await tx`update subscriptions set period_start = case when plan_code = ${i.plan_code} and status = 'active' and period_end > now() then period_start else now() end,
        period_end = case when plan_code = ${i.plan_code} and status = 'active' and period_end > now() then period_end else now() end + interval '1 month', plan_code = ${i.plan_code}, status = 'active', updated_at = now() where workspace_id = ${i.workspace_id}`;
      await audit(tx, i.workspace_id, uid, b.approve ? "invoice.approved" : "invoice.rejected", id); return { ok: true, already: false };
    }));
  } catch (e) { if ((e as { code?: string }).code === "23505") throw new HttpError(409, "bank_reference_used"); throw e; }
});
const PUBLIC_KEYS = ["business_details"], KEYS = [...PUBLIC_KEYS, "khqr_merchant"];
workspace.put("/platform/settings/:key", async (c) => { platform(c); const k = c.req.param("key"); if (!KEYS.includes(k)) throw new HttpError(404, "not_found"); const v = await body(c, z.record(z.string().max(60), z.string().max(2000))); const { sql } = c.var.ctx; await sql`insert into platform_settings(key, value, is_public, updated_by) values (${k}, ${sql.json(v)}, ${PUBLIC_KEYS.includes(k)}, ${c.var.userId}) on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`; await audit(sql, null, c.var.userId, "platform.settings", k); return c.json({ ok: true }); });
workspace.put("/platform/plans/:code", async (c) => { platform(c); const b = await body(c, z.object({ price_usd_cents: z.number().int().min(0).max(1_000_000), ai_replies: z.number().int().min(0).max(1_000_000), seats: z.number().int().min(1).max(500), channels_per_provider: z.number().int().min(1).max(50) })); const { sql } = c.var.ctx; found((await sql`update plans set ${sql(b)} where code = ${c.req.param("code")} returning code`)[0]); await audit(sql, null, c.var.userId, "platform.plan", c.req.param("code"), b); return c.json({ ok: true }); });
workspace.post("/platform/jobs/:seq/retry", async (c) => { platform(c); const { sql } = c.var.ctx; found((await sql`update job_outbox set status = 'pending', attempts = 0, run_after = now(), finished_at = null where seq = ${Number(c.req.param("seq")) || 0} and status = 'dead' returning seq`)[0]); await audit(sql, null, c.var.userId, "platform.job_retry", c.req.param("seq")); return c.json({ ok: true }); });
