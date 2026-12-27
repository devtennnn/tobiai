export class ApiError extends Error { constructor(public code: string, public status: number, public detail?: string) { super(code); } }
export type Call = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;
let getToken: () => Promise<string | null> = async () => null;
export const setTokenSource = (f: typeof getToken) => { getToken = f; };
export const call: Call = async (method, path, body) => {
  const token = await getToken(), blob = body instanceof Blob; let res: Response;
  try { res = await fetch(`/api${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !blob ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: blob ? body : JSON.stringify(body) } : {}) }); }
  catch { throw new ApiError("network", 0); }
  const data = await res.json().catch(() => null) as any;
  if (!res.ok) throw new ApiError(data?.error ?? (res.status >= 500 ? "network" : "not_found"), res.status, data?.message);
  return data;
};
