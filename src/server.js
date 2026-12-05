// Server side: framework-free handlers that take a Request and return a Response, for
// Vercel functions, middleware or any web-standard runtime. Keys come from the
// environment (Doppler at runtime), never from files.

import { signToken, checkSecret } from './tokens.js';
import { spend, DEFAULT_LIMITS } from './budget.js';
import { senderFromEnv } from './senders.js';

export { signToken, verifyToken } from './tokens.js';
export { memoryStore, DEFAULT_LIMITS } from './budget.js';
export { resendSender, fakeSender, senderFromEnv, UNSUBSCRIBE_PLACEHOLDER } from './senders.js';

export const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const CONFIRM_TTL = 2 * 86_400;
const MAX_BODY = 4096;
const TIMEOUT_MS = 5000;
const ID = /^[\w.-]{1,100}$/; // a site-tracking visitor id: GA4 client id or a UUID

// RFC 5321 caps an address at 254 characters. No spaces, quotes, angle brackets, commas
// or line breaks, so an address can never add a header or a second recipient.
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** The address in a canonical form, or null if it is not one this package accepts. */
export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

async function sha256Hex(text) {
  const subtle = (globalThis.crypto ?? (await import('node:crypto')).webcrypto).subtle;
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0].trim();
  return forwarded || request.headers.get('x-real-ip') || 'unknown';
}

async function readFields(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      const data = JSON.parse(text);
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/**
 * Build the handlers for one site. Every option has an env form in newsletterFromEnv.
 * @param {object} opts see server.d.ts NewsletterOptions
 */
export function newsletter(opts) {
  const { siteName, from, secret, turnstileSecret, sender, store, limits = DEFAULT_LIMITS,
    fetch = globalThis.fetch, now = () => Date.now() } = opts;
  const paths = { confirm: '/api/newsletter/confirm', unsubscribe: '/api/newsletter/unsubscribe', ...opts.paths };
  const site = new URL(opts.siteUrl ?? '');
  if (site.protocol !== 'https:' && site.hostname !== 'localhost') throw new TypeError('site-newsletter: NEWSLETTER_SITE_URL must be https');
  if (!siteName || !from || /[\r\n]/.test(siteName + from)) throw new TypeError('site-newsletter: site name and NEWSLETTER_FROM are required, one line each');
  checkSecret(secret);
  if (!turnstileSecret) throw new TypeError('site-newsletter: TURNSTILE_SECRET_KEY is not set');
  if (!sender) throw new TypeError('site-newsletter: no sender');
  if (typeof store?.incr !== 'function') {
    throw new TypeError('site-newsletter: pass a send budget store: a shared one in production, memoryStore() only for one process');
  }
  // Links in mail are built from the configured site URL, never from the request's Host.
  const link = (path, token) => `${site.origin}${path}?token=${encodeURIComponent(token)}`;

  async function turnstileOk(token, ip) {
    if (typeof token !== 'string' || !token || token.length > 2048) return false;
    const body = new URLSearchParams({ secret: turnstileSecret, response: token });
    if (ip !== 'unknown') body.set('remoteip', ip);
    const res = await fetch(TURNSTILE_VERIFY, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Turnstile siteverify gave HTTP ${res.status}`);
    return (await res.json()).success === true;
  }

  /** POST: email + Turnstile token -> unconfirmed contact and a confirm mail. */
  async function subscribe(request) {
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const fields = await readFields(request);
    if (!fields) return json({ error: 'bad_request' }, 400);
    const email = normalizeEmail(fields.email);
    if (!email) return json({ error: 'bad_email' }, 400);
    const ip = clientIp(request);
    try {
      if (!(await turnstileOk(fields['cf-turnstile-response'], ip))) return json({ error: 'turnstile' }, 403);
    } catch (err) {
      console.error('site-newsletter: Turnstile check failed', err.message);
      return json({ error: 'unavailable' }, 503);
    }
    const over = await spend({ ip, emailKey: await sha256Hex(email) }, { store, limits, now: now() });
    if (over) return json({ error: 'busy' }, 429);
    // Visitor ids from site-tracking ride in the token, so confirm can join sign_up to
    // the visitor who filled in the form.
    const ids = {};
    if (ID.test(fields.client_id ?? '')) ids.c = fields.client_id;
    if (ID.test(fields.distinct_id ?? '')) ids.d = fields.distinct_id;
    try {
      await sender.addContact(email);
      const token = await signToken('confirm', { e: email, ...ids }, { secret, ttlSeconds: CONFIRM_TTL, now: now() });
      const url = link(paths.confirm, token);
      const name = escapeHtml(siteName);
      await sender.sendMail({
        from, to: email, subject: `Confirm your subscription to ${siteName}`,
        html: `<p>Please confirm you want the ${name} newsletter:</p><p><a href="${escapeHtml(url)}">Yes, subscribe me</a></p>`
          + `<p>If you did not ask for it, ignore this mail and nothing more will be sent.</p>`,
        text: `Please confirm you want the ${siteName} newsletter:\n${url}\n\nIf you did not ask for it, ignore this mail and nothing more will be sent.`,
      });
    } catch (err) {
      console.error('site-newsletter: subscribe failed', err.message);
      return json({ error: 'unavailable' }, 502);
    }
    return json({ ok: true });
  }

  return { subscribe };
}

/**
 * newsletter() configured from the environment. Overrides win; { store } is required.
 */
export function newsletterFromEnv(env = process.env, overrides = {}) {
  return newsletter({
    siteUrl: env.NEWSLETTER_SITE_URL,
    siteName: env.NEWSLETTER_SITE_NAME,
    from: env.NEWSLETTER_FROM,
    secret: env.NEWSLETTER_SECRET,
    turnstileSecret: env.TURNSTILE_SECRET_KEY,
    sender: overrides.sender ?? senderFromEnv(env),
    ...overrides,
  });
}
