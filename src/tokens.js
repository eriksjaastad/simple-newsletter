// Signed, expiring tokens for the confirm and unsubscribe links. A token is
// base64url(JSON payload) "." base64url(HMAC-SHA256), keyed by NEWSLETTER_SECRET. The
// payload names its purpose, so an unsubscribe token can never confirm and the other way
// round. Web Crypto only, so it runs in Node and edge runtimes alike; its verify compares
// the signature in constant time.

const MIN_SECRET = 32;
const enc = new TextEncoder();

async function subtle() {
  return (globalThis.crypto ?? (await import('node:crypto')).webcrypto).subtle;
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Throw unless the secret is long enough to sign with. */
export function checkSecret(secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET) {
    throw new TypeError(`simple-newsletter: NEWSLETTER_SECRET must be at least ${MIN_SECRET} characters`);
  }
}

async function key(secret) {
  checkSecret(secret);
  return (await subtle()).importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/**
 * Sign a token for one purpose that expires after ttlSeconds.
 * @param {'confirm' | 'unsubscribe'} purpose
 * @param {object} data e.g. { email }
 * @param {{ secret: string, ttlSeconds: number, now?: number }} opts now in ms
 */
export async function signToken(purpose, data, { secret, ttlSeconds, now = Date.now() }) {
  const payload = enc.encode(JSON.stringify({ ...data, p: purpose, x: Math.floor(now / 1000) + ttlSeconds }));
  const sig = new Uint8Array(await (await subtle()).sign('HMAC', await key(secret), payload));
  return `${b64url(payload)}.${b64url(sig)}`;
}

/**
 * The token's data if it is well formed, signed with this secret, for this purpose and
 * not expired; otherwise null. Never throws on a bad token, only on a bad secret.
 * @returns {Promise<object | null>}
 */
export async function verifyToken(token, purpose, { secret, now = Date.now() }) {
  const k = await key(secret);
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  let payload, data;
  try {
    payload = unb64url(body);
    if (!(await (await subtle()).verify('HMAC', k, unb64url(sig), payload))) return null;
    data = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null; // malformed base64 or JSON: not a token we signed
  }
  if (data?.p !== purpose || !Number.isInteger(data.x) || data.x * 1000 <= now) return null;
  const { p, x, ...rest } = data;
  return rest;
}
