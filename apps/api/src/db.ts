import postgres, { type Sql, type TransactionSql } from "postgres";
import type { Env } from "./env.ts";
export type Tx = TransactionSql;
export type Db = Sql | TransactionSql;

export function connect(env: Env, max = 4): Sql {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) throw new Error("database_not_configured");
  return postgres(url, { max, fetch_types: false, idle_timeout: 20, connect_timeout: 10, onnotice: () => {},
    types: { int8: { to: 20, from: [20], serialize: String, parse: Number }, date: { to: 1082, from: [1082], serialize: String, parse: (v: string) => v } } }) as unknown as Sql;
}
/** Runs reads as the end user, so Postgres RLS is a second, independent tenant check. */
export function asUser<T>(sql: Sql, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    return fn(tx);
  }) as Promise<T>;
}
export const audit = (db: Db, ws: string | null, actor: string | null, action: string, target?: string | null, detail: object = {}) =>
  db`insert into audit_events(workspace_id, actor_id, action, target, detail) values (${ws}, ${actor}, ${action}, ${target ?? null}, ${db.json(detail as never)})`;

export async function rateLimit(db: Db, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const [r] = await db<{ count: number }[]>`
    insert into rate_limits(key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      count = case when rate_limits.window_start < now() - make_interval(secs => ${windowSeconds}) then 1 else rate_limits.count + 1 end,
      window_start = case when rate_limits.window_start < now() - make_interval(secs => ${windowSeconds}) then now() else rate_limits.window_start end
    returning count`;
  return r!.count <= limit;
}
