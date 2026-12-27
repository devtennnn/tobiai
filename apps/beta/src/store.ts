import type { SandboxState } from "@tob/shared";
interface Row { kind: string; id: string; parent_id: string | null; pos: number; data: string }
export interface Loaded { version: number; state: SandboxState; before: Map<string, Row> }

export async function load(db: D1Database, ws: string): Promise<Loaded | null> {
  const [v, e] = await db.batch<any>([db.prepare("SELECT version FROM workspaces WHERE id = ?").bind(ws), db.prepare("SELECT kind, id, parent_id, pos, data FROM entities WHERE workspace_id = ? ORDER BY pos").bind(ws)]);
  if (!v!.results[0]) return null;
  const stale = new Date(Date.now() - 120_000).toISOString();
  const before = new Map<string, Row>(), by: Record<string, any[]> = {}, msgs = new Map<string, any[]>();
  for (const r of e!.results as Row[]) { before.set(`${r.kind}:${r.id}`, r); const d = JSON.parse(r.data); if (r.kind === "message") { if (d.status === "sending" && d.dispatched_at < stale) { d.status = "unknown"; d.error_code = "worker_interrupted"; } const l = msgs.get(r.parent_id!) ?? []; l.push(d); msgs.set(r.parent_id!, l); } else (by[r.kind] ??= []).push(d); }
  for (const l of msgs.values()) l.sort((x, y) => x.created_at.localeCompare(y.created_at) || x.seq - y.seq); // Telegram can deliver late
  return { version: v!.results[0].version, before, state: { workspace: by.workspace![0], agent: by.agent![0], meta: by.meta![0], faqs: by.faq ?? [], products: by.product ?? [], contacts: by.contact ?? [], orders: by.order ?? [], convs: (by.conversation ?? []).map((c) => ({ ...c, messages: msgs.get(c.id) ?? [] })) } };
}
function rows(s: SandboxState): Row[] {
  const list = (kind: string, l: any[]) => l.map((x, pos): Row => ({ kind, id: x.id, parent_id: null, pos, data: JSON.stringify(x) }));
  // New faqs, products, contacts and orders are put first, so positions count from the end and old rows keep theirs.
  const front = (kind: string, l: any[]) => list(kind, l).map((r) => ({ ...r, pos: r.pos - l.length }));
  return [{ kind: "workspace", id: "workspace", parent_id: null, pos: 0, data: JSON.stringify(s.workspace) }, { kind: "agent", id: "agent", parent_id: null, pos: 0, data: JSON.stringify(s.agent) }, { kind: "meta", id: "meta", parent_id: null, pos: 0, data: JSON.stringify(s.meta) },
    ...front("faq", s.faqs), ...front("product", s.products), ...front("contact", s.contacts), ...front("order", s.orders), ...list("conversation", s.convs.map(({ messages: _, ...c }) => c)),
    ...s.convs.flatMap((c) => c.messages.map((m: any): Row => ({ kind: "message", id: m.id, parent_id: c.id, pos: m.seq, data: JSON.stringify(m) })))];
}
const put = (db: D1Database, ws: string, r: Row) => db.prepare("INSERT INTO entities(workspace_id, kind, id, parent_id, pos, data) VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id, kind, id) DO UPDATE SET data = excluded.data, pos = excluded.pos").bind(ws, r.kind, r.id, r.parent_id, r.pos, r.data);
export const insertAll = (db: D1Database, ws: string, s: SandboxState) => rows(s).map((r) => put(db, ws, r));
/** Writes only changed rows in one D1 batch (a transaction). Returns false if someone else saved first. */
export async function save(db: D1Database, ws: string, l: Loaded, extra: D1PreparedStatement[] = []): Promise<boolean> {
  const after = rows(l.state), keep = new Set(after.map((r) => `${r.kind}:${r.id}`)), ops: D1PreparedStatement[] = [];
  for (const r of after) { const b = l.before.get(`${r.kind}:${r.id}`); if (!b || b.data !== r.data || b.pos !== r.pos) ops.push(put(db, ws, r)); }
  for (const [k, r] of l.before) if (!keep.has(k)) ops.push(db.prepare("DELETE FROM entities WHERE workspace_id = ? AND kind = ? AND id = ?").bind(ws, r.kind, r.id));
  if (!ops.length && !extra.length) return true;
  try { await db.batch([db.prepare("UPDATE workspaces SET version = CASE WHEN version = ? THEN version + 1 END WHERE id = ?").bind(l.version, ws), ...ops, ...extra]); return true; }
  catch (e) { if (/NOT NULL constraint failed: workspaces\.version|FOREIGN KEY constraint/.test(String(e))) return false; throw e; }
}
