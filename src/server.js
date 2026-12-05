// Server side: framework-free handlers that take a Request and return a Response, for
// Vercel functions, middleware or any web-standard runtime. Keys come from the
// environment (for example a secrets manager such as Doppler), never from files.

import { signToken, verifyToken, checkSecret } from './tokens.js';
import { spend, count, DEFAULT_LIMITS } from './budget.js';
import { senderFromEnv } from './senders.js';

export { signToken, verifyToken } from './tokens.js';
export { memoryStore, DEFAULT_LIMITS } from './budget.js';
export { resendSender, fakeSender, senderFromEnv, UNSUBSCRIBE_PLACEHOLDER } from './senders.js';

export const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const CONFIRM_TTL = 2 * 86_400;
export const UNSUBSCRIBE_TTL = 365 * 86_400; // well past the 30 days US law wants a link to work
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

const DEFAULT_PATHS = Object.freeze({ confirm: '/api/newsletter/confirm', unsubscribe: '/api/newsletter/unsubscribe' });

// Links in mail are built from the configured site URL, never from the request's Host.
function siteOrigin(siteUrl) {
  const site = new URL(siteUrl ?? '');
  if (site.protocol !== 'https:' && site.hostname !== 'localhost') throw new TypeError('site-newsletter: NEWSLETTER_SITE_URL must be https');
  return site.origin;
}
const linkTo = (origin, path, token) => `${origin}${path}?token=${encodeURIComponent(token)}`;

/**
 * The unsubscribe link and RFC 8058 one-click headers for one reader, for senders that
 * mail each reader themselves (newsletter-send passes it to sendBroadcast as personalize).
 * @param {{ siteUrl: string, secret: string, path?: string, now?: () => number }} opts
 * @returns {(email: string) => Promise<{ unsubscribeUrl: string, headers: Record<string, string> }>}
 */
export function personalizer({ siteUrl, secret, path = DEFAULT_PATHS.unsubscribe, now = () => Date.now() }) {
  const origin = siteOrigin(siteUrl);
  checkSecret(secret);
  return async (email) => {
    const token = await signToken('unsubscribe', { e: email }, { secret, ttlSeconds: UNSUBSCRIBE_TTL, now: now() });
    const unsubscribeUrl = linkTo(origin, path, token);
    return { unsubscribeUrl, headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
  };
}

/**
 * Build the handlers for one site. Every option has an env form in newsletterFromEnv.
 * @param {object} opts see server.d.ts NewsletterOptions
 */
export function newsletter(opts) {
  const { siteName, from, secret, turnstileSecret, sender, limits = DEFAULT_LIMITS,
    fetch = globalThis.fetch, now = () => Date.now() } = opts;
  const paths = { ...DEFAULT_PATHS, ...opts.paths };
  const origin = siteOrigin(opts.siteUrl);
  if (!siteName || !from || /[\r\n]/.test(siteName + from)) throw new TypeError('site-newsletter: site name and NEWSLETTER_FROM are required, one line each');
  checkSecret(secret);
  if (!turnstileSecret) throw new TypeError('site-newsletter: TURNSTILE_SECRET_KEY is not set');
  if (!sender) throw new TypeError('site-newsletter: no sender');
  if (typeof opts.store?.incr !== 'function') {
    throw new TypeError('site-newsletter: pass a send budget store: a shared one in production, memoryStore() only for one process');
  }
  // Several sites may share one store, so every key starts with this site's host.
  const host = new URL(origin).host;
  const store = { incr: (key, ttl) => opts.store.incr(`${host}:${key}`, ttl) };
  const link = (path, token) => linkTo(origin, path, token);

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
    let over;
    try {
      over = await spend({ ip, emailKey: await sha256Hex(email) }, { store, limits, now: now() });
    } catch (err) {
      console.error('site-newsletter: send budget store failed', err.message);
      return json({ error: 'unavailable' }, 503);
    }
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

  // A small HTML page for the links in mail. no-referrer keeps the token in the URL out
  // of any later request; noindex keeps these pages out of search.
  function page(title, body, status = 200) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
      + `<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>`
      + `<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
    return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' } });
  }
  const p = (text) => `<p>${escapeHtml(text)}</p>`;
  // A page whose button POSTs the same token back. Link scanners in mail systems open
  // links with GET, so a GET never changes anything.
  const button = (title, text, label, token) => page(title,
    `${p(text)}<form method="post" action="?token=${escapeHtml(encodeURIComponent(token))}"><button type="submit">${escapeHtml(label)}</button></form>`);
  const tokenOf = (request) => new URL(request.url).searchParams.get('token');
  const expired = () => page('This link has expired', p('Please sign up again on the site.'), 400);

  async function signUp(ids) {
    let tracking = opts.tracking;
    if (tracking === undefined) {
      try {
        tracking = await import('site-tracking/server');
      } catch (err) {
        if (err?.code !== 'ERR_MODULE_NOT_FOUND') console.warn('site-newsletter: site-tracking did not load', err.message);
        return 'skipped';
      }
    }
    if (!tracking?.trackServer) return 'skipped';
    try {
      return await tracking.trackServer('sign_up', { method: 'newsletter' }, { clientId: ids.c, distinctId: ids.d }, opts.analytics ?? {});
    } catch (err) {
      console.warn('site-newsletter: sign_up was not sent', err.message);
      return 'failed';
    }
  }

  async function firstConfirm(token) {
    try {
      return (await count(store, `newsletter:confirmed:${await sha256Hex(token)}`, CONFIRM_TTL)) === 1;
    } catch (err) {
      console.warn('site-newsletter: send budget store failed, sign_up skipped', err.message);
      return false;
    }
  }

  /** GET: a confirm button. POST: join the list and send sign_up. */
  async function confirm(request) {
    if (request.method !== 'GET' && request.method !== 'POST') return page('Not allowed', '', 405);
    const token = tokenOf(request);
    const data = await verifyToken(token, 'confirm', { secret, now: now() });
    if (!data) return expired();
    if (request.method === 'GET') {
      return button('Confirm your subscription', `Get the ${siteName} newsletter at ${data.e}?`, 'Yes, subscribe me', token);
    }
    let result;
    try {
      result = await sender.confirmContact(data.e);
    } catch (err) {
      console.error('site-newsletter: confirm failed', err.message);
      return page('Something went wrong', p('Please try the link again later.'), 502);
    }
    if (result.suppressed) {
      return page('Not subscribed', p('This address asked earlier to get no newsletters from us, so it was not subscribed.'));
    }
    // One sign_up per sign-up: each form submission mails its own token, so the token
    // counts once. A double click, a resubmit or two instances racing on one token send
    // one event; a retry after a failure still sends it, since the count is taken after
    // the subscription succeeded.
    if (await firstConfirm(token)) await signUp(data);
    return page('You are subscribed', p(`Thanks! The ${siteName} newsletter will come to ${data.e}.`));
  }

  /** GET: an unsubscribe button. POST (the button, or a mail app's one-click per RFC 8058): leave the list. */
  async function unsubscribe(request) {
    if (request.method !== 'GET' && request.method !== 'POST') return page('Not allowed', '', 405);
    const token = tokenOf(request);
    const data = await verifyToken(token, 'unsubscribe', { secret, now: now() });
    if (!data) return page('This link has expired', p('Use the unsubscribe link in a more recent newsletter.'), 400);
    if (request.method === 'GET') {
      return button('Unsubscribe', `Stop the ${siteName} newsletter to ${data.e}?`, 'Unsubscribe', token);
    }
    try {
      await sender.removeContact(data.e);
    } catch (err) {
      console.error('site-newsletter: unsubscribe failed', err.message);
      return page('Something went wrong', p('Please try again later.'), 502);
    }
    return page('You are unsubscribed', p(`No more ${siteName} newsletters will go to ${data.e}.`));
  }

  return { subscribe, confirm, unsubscribe };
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
