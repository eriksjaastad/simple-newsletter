import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newsletter, newsletterFromEnv, fakeSender, verifyToken, memoryStore, normalizeEmail, TURNSTILE_VERIFY } from '../src/server.js';

const secret = 'test-secret-that-is-at-least-32-characters';
const quiet = (t) => t.mock.method(console, 'error', () => {});

function turnstile(success = true, status = 200) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: Object.fromEntries(init.body) });
    return new Response(JSON.stringify({ success }), { status });
  };
  return { fetch, calls };
}

function setup({ success = true, status, ...extra } = {}) {
  const sender = fakeSender();
  const ts = turnstile(success, status);
  const nl = newsletter({ siteUrl: 'https://example.com', siteName: 'Example', from: 'Example <news@example.com>',
    secret, turnstileSecret: 'ts_secret', sender, fetch: ts.fetch, store: memoryStore(), ...extra });
  return { nl, sender, ts };
}

const post = (fields, { ip = '203.0.113.9', json = true, host } = {}) => new Request('https://evil.test/api/newsletter/subscribe', {
  method: 'POST',
  headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded', 'x-forwarded-for': `${ip}, 10.0.0.1`, ...(host && { host }) },
  body: json ? JSON.stringify(fields) : new URLSearchParams(fields),
});
const fields = (extra) => ({ email: ' Reader@Example.com ', 'cf-turnstile-response': 'tok', ...extra });

test('subscribe adds an unconfirmed contact and mails a confirm link on the site URL', async () => {
  const { nl, sender, ts } = setup();
  const res = await nl.subscribe(post(fields({ client_id: '123.456', distinct_id: 'd3b1-uuid' })));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(sender.contacts.get('reader@example.com'), 'pending');
  assert.deepEqual(ts.calls, [{ url: TURNSTILE_VERIFY, body: { secret: 'ts_secret', response: 'tok', remoteip: '203.0.113.9' } }]);
  const [mail] = sender.sent;
  assert.equal(mail.to, 'reader@example.com');
  assert.equal(mail.from, 'Example <news@example.com>');
  assert.match(mail.subject, /Confirm your subscription to Example/);
  const link = mail.text.match(/https:\/\/\S+/)[0];
  assert.ok(link.startsWith('https://example.com/api/newsletter/confirm?token='), link);
  const token = new URL(link).searchParams.get('token');
  assert.deepEqual(await verifyToken(token, 'confirm', { secret }), { e: 'reader@example.com', c: '123.456', d: 'd3b1-uuid' });
  assert.ok(mail.html.includes(`token=${encodeURIComponent(token)}`));
});

test('subscribe takes a plain form post too, and drops visitor ids that are not ids', async () => {
  const { nl, sender } = setup();
  const res = await nl.subscribe(post(fields({ client_id: 'a b<script>' }), { json: false }));
  assert.equal(res.status, 200);
  const token = new URL(sender.sent[0].text.match(/https:\/\/\S+/)[0]).searchParams.get('token');
  assert.deepEqual(await verifyToken(token, 'confirm', { secret }), { e: 'reader@example.com' });
});

test('subscribe refuses a bad email before asking Turnstile', async () => {
  for (const email of ['', 'no-at', 'a@b', 'a b@example.com', 'a@example.com\r\nBcc: x@evil.test', 'a,b@example.com',
    '<a@example.com>', `${'a'.repeat(250)}@example.com`, 42]) {
    const { nl, sender, ts } = setup();
    const res = await nl.subscribe(post(fields({ email })));
    assert.equal(res.status, 400, String(email));
    assert.equal(ts.calls.length + sender.sent.length + sender.contacts.size, 0);
  }
});

test('subscribe refuses a failed or missing Turnstile token', async () => {
  const { nl, sender } = setup({ success: false });
  assert.equal((await nl.subscribe(post(fields()))).status, 403);
  const missing = setup();
  assert.equal((await missing.nl.subscribe(post(fields({ 'cf-turnstile-response': '' })))).status, 403);
  assert.equal(missing.ts.calls.length, 0);
  assert.equal(sender.sent.length + sender.contacts.size, 0);
});

test('subscribe says unavailable when Turnstile itself fails', async (t) => {
  quiet(t);
  const { nl, sender } = setup({ status: 500 });
  assert.equal((await nl.subscribe(post(fields()))).status, 503);
  assert.equal(sender.sent.length, 0);
});

test('subscribe stops at each send budget cap on its own', async () => {
  const big = 100;
  const cases = [
    ['perIpPerDay', { perIpPerDay: 2, perEmailPerDay: big, perDay: big }, (i) => [`r${i}@example.com`, '1.1.1.1']],
    ['perEmailPerDay', { perIpPerDay: big, perEmailPerDay: 2, perDay: big }, (i) => ['same@example.com', `10.0.0.${i}`]],
    ['perDay', { perIpPerDay: big, perEmailPerDay: big, perDay: 2 }, (i) => [`r${i}@example.com`, `10.0.0.${i}`]],
  ];
  for (const [name, limits, who] of cases) {
    const { nl, sender } = setup({ limits });
    const status = async (i) => { const [email, ip] = who(i); return (await nl.subscribe(post(fields({ email }), { ip }))).status; };
    assert.equal(await status(1), 200, name);
    assert.equal(await status(2), 200, `${name}: the boundary request is allowed`);
    const before = sender.contacts.size;
    assert.equal(await status(3), 429, `${name}: one past the cap`);
    assert.equal(sender.sent.length, 2, name);
    assert.equal(sender.contacts.size, before, `${name}: no contact added past the cap`);
  }
});

test('a flood from one IP or at one address leaves the site\'s day for others', async () => {
  const { nl } = setup({ limits: { perIpPerDay: 1, perEmailPerDay: 1, perDay: 3 } });
  for (let i = 0; i < 20; i++) await nl.subscribe(post(fields({ email: `f${i}@example.com` }), { ip: '6.6.6.6' }));
  for (let i = 0; i < 20; i++) await nl.subscribe(post(fields({ email: 'victim@example.com' }), { ip: `7.7.${i}.1` }));
  assert.equal((await nl.subscribe(post(fields({ email: 'other@example.com' }), { ip: '8.8.8.8' }))).status, 200);
});

test('handlers built separately share limits through one store, and a store is required', async () => {
  const store = memoryStore();
  const limits = { perIpPerDay: 1, perEmailPerDay: 9, perDay: 9 };
  const a = setup({ store, limits });
  const b = setup({ store, limits });
  assert.equal((await a.nl.subscribe(post(fields()))).status, 200);
  assert.equal((await b.nl.subscribe(post(fields({ email: 'x@example.com' })))).status, 429);
  assert.throws(() => setup({ store: undefined }), /send budget store/);
});

test('two sites sharing one store keep separate budgets, every key under the site host', async () => {
  const keys = [];
  const shared = memoryStore();
  const store = { incr: (key, ttl) => { keys.push(key); return shared.incr(key, ttl); } };
  const limits = { perIpPerDay: 1, perEmailPerDay: 9, perDay: 9 };
  const a = setup({ store, limits });
  const b = setup({ store, limits, siteUrl: 'https://other.example' });
  assert.equal((await a.nl.subscribe(post(fields()))).status, 200);
  assert.equal((await b.nl.subscribe(post(fields()))).status, 200);
  assert.equal((await a.nl.subscribe(post(fields({ email: 'x@example.com' })))).status, 429);
  assert.ok(keys.length > 0 && keys.every((k) => k.startsWith('example.com:newsletter:') || k.startsWith('other.example:newsletter:')), keys.join(' '));
});

test('the budget resets the next day', async () => {
  let t = Date.UTC(2026, 11, 5, 23, 0);
  const now = () => t;
  const { nl } = setup({ limits: { perIpPerDay: 1, perEmailPerDay: 1, perDay: 1 }, store: memoryStore({ now }), now });
  assert.equal((await nl.subscribe(post(fields()))).status, 200);
  assert.equal((await nl.subscribe(post(fields()))).status, 429);
  t += 2 * 3600_000;
  assert.equal((await nl.subscribe(post(fields()))).status, 200);
});

test('subscribe says unavailable when the budget store fails, and sends nothing', async (t) => {
  quiet(t);
  for (const incr of [async () => { throw new Error('redis down'); }, async () => undefined, async () => 0, async () => '1']) {
    const { nl, sender } = setup({ store: { incr } });
    assert.equal((await nl.subscribe(post(fields()))).status, 503);
    assert.equal(sender.sent.length + sender.contacts.size, 0);
  }
});

test('subscribe reports a sender failure instead of success', async (t) => {
  quiet(t);
  const { nl, sender } = setup();
  sender.sendMail = async () => { throw new Error('Resend down'); };
  assert.equal((await nl.subscribe(post(fields()))).status, 502);
});

test('subscribe refuses other methods and junk bodies', async () => {
  const { nl } = setup();
  assert.equal((await nl.subscribe(new Request('https://example.com/x'))).status, 405);
  const junk = new Request('https://example.com/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
  assert.equal((await nl.subscribe(junk)).status, 400);
  const big = new Request('https://example.com/x', { method: 'POST', body: 'a'.repeat(5000) });
  assert.equal((await nl.subscribe(big)).status, 400);
});

test('configuration is checked when the handlers are built', () => {
  const base = { siteUrl: 'https://example.com', siteName: 'E', from: 'n@example.com', secret, turnstileSecret: 't',
    sender: fakeSender(), store: memoryStore() };
  assert.throws(() => newsletter({ ...base, siteUrl: 'http://example.com' }), /https/);
  assert.throws(() => newsletter({ ...base, from: 'n@example.com\r\nBcc: x@evil.test' }), /one line/);
  assert.throws(() => newsletter({ ...base, turnstileSecret: '' }), /TURNSTILE_SECRET_KEY/);
  assert.ok(newsletter({ ...base, siteUrl: 'http://localhost:3000' }).subscribe);
  const env = { NEWSLETTER_SITE_URL: 'https://example.com', NEWSLETTER_SITE_NAME: 'E', NEWSLETTER_FROM: 'n@example.com',
    NEWSLETTER_SECRET: secret, TURNSTILE_SECRET_KEY: 't', NEWSLETTER_SENDER: 'fake' };
  assert.ok(newsletterFromEnv(env, { store: memoryStore() }).subscribe);
  assert.throws(() => newsletterFromEnv(env), /send budget store/);
});

test('normalizeEmail lowercases and trims, and accepts plus addresses', () => {
  assert.equal(normalizeEmail(' A+news@Example.CO.uk '), 'a+news@example.co.uk');
  assert.equal(normalizeEmail('a@-example.com'), null);
  assert.equal(normalizeEmail("O'Brien@example.com"), "o'brien@example.com");
});
