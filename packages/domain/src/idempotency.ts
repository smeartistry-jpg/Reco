// Idempotency keys (RECO-M0-07). A client sends one Idempotency-Key per user action and reuses
// it on every retry; the API runs the action once and answers every retry with the first
// response. These are the pure rules both sides share. Storage lives in apps/api.

/** Keys are kept at least this long. A retry after that runs the action again. */
export const IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

/** 1 to 255 visible ASCII characters (a UUID is the usual choice). */
export function isValidIdempotencyKey(key: unknown): key is string {
  return typeof key === 'string' && /^[\x21-\x7e]{1,255}$/.test(key);
}

/**
 * JSON with object keys sorted at every level, so {"a":1,"b":2} and {"b":2,"a":1} count as the
 * same request body. undefined members are dropped, as JSON.stringify does.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const entries = Object.keys(value)
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

export type IdempotencyDecision = 'run' | 'replay' | 'mismatch';

/**
 * What to do with a request, given the stored (unexpired) entry for the same caller and key.
 * The request hash covers the method, route, path parameters and body.
 */
export function decideIdempotentRequest(stored: { requestHash: string } | null, requestHash: string): IdempotencyDecision {
  if (!stored) return 'run';
  return stored.requestHash === requestHash ? 'replay' : 'mismatch';
}

/**
 * Should a client keep the same key for its next attempt? Yes when it can't know whether the
 * action ran (no response, a server error, still in progress, rate limited). No once the API has
 * given a definite answer: success, or a refusal the user must fix first.
 */
export function keepIdempotencyKey(status: number | 'network_error'): boolean {
  return status === 'network_error' || status === 409 || status === 429 || status >= 500;
}

/**
 * Client helper: one key per user action, reused on retry. `newKey` makes a random key
 * (crypto.randomUUID in the browser, expo-crypto on the phone), so this file needs no dependencies.
 *
 *   const pay = idempotentAction(() => crypto.randomUUID());
 *   const res = await fetch(url, { method: 'POST', headers: { 'Idempotency-Key': pay.key() }, body });
 *   pay.settle(res.status);  // or pay.settle('network_error') if fetch threw
 */
export function idempotentAction(newKey: () => string) {
  let current: string | null = null;
  return {
    /** The key to send: the same one on every attempt until a definite answer arrives. */
    key: (): string => (current ??= newKey()),
    /** Record how an attempt ended. After a definite answer, the next call to key() starts a new action. */
    settle(status: number | 'network_error'): void {
      if (!keepIdempotencyKey(status)) current = null;
    },
  };
}
