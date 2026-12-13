// Technician app session. The refresh token lives only in the phone's secure storage
// (Keychain / Keystore); the 15-minute access token lives only in memory.
import * as SecureStore from 'expo-secure-store';

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';
const REFRESH_KEY = 'reco.refreshToken';

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export interface Result { ok: boolean; detail?: string }

async function post(path: string, body?: object, token?: string | null) {
  const headers: Record<string, string> = body ? { 'content-type': 'application/json' } : {};
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  return { ok: res.ok, json };
}

async function keep(json: { accessToken: string; refreshToken: string }) {
  accessToken = json.accessToken;
  await SecureStore.setItemAsync(REFRESH_KEY, json.refreshToken);
}

export async function requestCode(phone: string): Promise<Result> {
  const { ok, json } = await post('/auth/otp/request', { phone });
  return { ok, detail: json?.detail ?? json?.message };
}

export async function verifyCode(phone: string, code: string): Promise<Result> {
  const { ok, json } = await post('/auth/otp/verify', { phone, code, client: 'app' });
  if (ok) await keep(json);
  return { ok, detail: json?.detail };
}

/**
 * Each refresh token works once, and using one twice signs the session out (theft protection).
 * So concurrent callers share a single refresh instead of each starting their own.
 */
export function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    const stored = await SecureStore.getItemAsync(REFRESH_KEY);
    if (!stored) return false;
    const { ok, json } = await post('/auth/token/refresh', { refreshToken: stored });
    if (ok) await keep(json);
    else await forget();
    return ok;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function forget() {
  accessToken = null;
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}

export async function signOut(): Promise<void> {
  if (accessToken || (await refresh())) await post('/auth/logout', undefined, accessToken).catch(() => undefined);
  await forget();
}
