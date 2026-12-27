export type SendResult = { kind: "accepted"; id: string } | { kind: "rejected"; code: string; retryAfter?: number; connection?: "error" | "revoked" } | { kind: "ambiguous"; code: string };
/** Standard messaging window for both providers, with a safety margin. */
export const WINDOW_MS = 24 * 3600_000 - 60_000;
export const windowOpen = (lastInbound: Date | null, now = Date.now()) => !!lastInbound && now - lastInbound.getTime() < WINDOW_MS;
