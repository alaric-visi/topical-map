/** Abuse protection: visitor identity, Turnstile, session tokens and rate limits. */
import type { Kv } from './kv';

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach(b => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

export async function sha256Hex(data: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(data)));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The signing secret: a dedicated one if set, otherwise derived from the API key. */
export function sessionSecret(env: (key: string) => string | undefined): string | null {
  const own = env('TOPICAL_MAP_SESSION_SECRET');
  if (own) return own;
  const apiKey = env('DSEEK') || env('DATAFORSEO_PASSWORD');
  return apiKey ? `derived:${apiKey}` : null;
}

/** The visitor's IP, preferring what the adapter reports over forwarded headers. */
export function clientIp(request: Request, getClientAddress?: () => string): string {
  try {
    const fromAdapter = getClientAddress?.();
    if (fromAdapter) return fromAdapter;
  } catch {
    // Some adapters don't provide a client address.
  }
  const h = request.headers;
  return h.get('cf-connecting-ip') || h.get('x-real-ip') || h.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

/** A keyed hash of the IP: enough to rate-limit, never stored in readable form. */
export async function visitorId(secret: string, ip: string): Promise<string> {
  return b64url(await hmac(secret, `visitor:${ip}`)).slice(0, 22);
}

export async function verifyTurnstile(secret: string, token: string, ip: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token, ...(ip !== 'unknown' ? { remoteip: ip } : {}) }),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

export interface Session {
  sid: string;
  visitor: string;
  exp: number;
  fills: number;
}

/** Short-lived signed token so one Turnstile check covers a whole map's follow-up calls. */
export async function signSession(secret: string, session: Session): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify(session)));
  return `${payload}.${b64url(await hmac(secret, payload))}`;
}

export async function verifySession(secret: string, token: string, visitor: string, now = Date.now()): Promise<Session | null> {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (!timingSafeEqual(sig, b64url(await hmac(secret, payload)))) return null;
  try {
    const session = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as Session;
    if (session.exp < now || session.visitor !== visitor) return null;
    return session;
  } catch {
    return null;
  }
}

export function dayStamp(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Seconds until midnight UTC, when daily counters reset. */
export function secondsUntilReset(now = Date.now()): number {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now) / 1000));
}

export async function hit(kv: Kv, key: string, limit: number, ttlSeconds: number, by = 1): Promise<{ ok: boolean; count: number }> {
  const count = await kv.incr(key, ttlSeconds, by);
  return { ok: count <= limit, count };
}
