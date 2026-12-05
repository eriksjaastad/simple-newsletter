import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newsletter, personalizer, fakeSender, resendSender, signToken, memoryStore, UNSUBSCRIBE_TTL } from '../src/server.js';

const secret = 'test-secret-that-is-at-least-32-characters';
const quiet = (t, level = 'error') => t.mock.method(console, level, () => {});

function setup({ sender = fakeSender(), ...extra } = {}) {
  const tracked = [];
  const tracking = { trackServer: async (...args) => { tracked.push(args); return { ga4: 'sent', posthog: 'sent' }; } };
  const nl = newsletter({ siteUrl: 'https://example.com', siteName: 'Example', from: 'news@example.com', secret,
    turnstileSecret: 't', sender, store: memoryStore(), tracking, analytics: { posthog: { apiKey: 'phc_test' } }, ...extra });
  return { nl, sender, tracked };
}
const token = (purpose, data, opts = {}) => signToken(purpose, data, { secret, ttlSeconds: 60, ...opts });
const at = (path, t, method = 'GET', body) => new Request(`https://example.com${path}?token=${encodeURIComponent(t)}`, { method, body });

test('confirm GET shows a button and changes nothing; POST subscribes and sends sign_up', async () => {
  const { nl, sender, tracked } = setup();
  await sender.addContact('a@example.com');
  const t = await token('confirm', { e: 'a@example.com', c: '1.2', d: 'v1' });
  const get = await nl.confirm(at('/api/newsletter/confirm', t));
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('referrer-policy'), 'no-referrer');
  const html = await get.text();
  assert.match(html, /<form method="post" action="\?token=[^"]+"><button type="submit">Yes, subscribe me/);
  assert.equal(sender.contacts.get('a@example.com'), 'pending');
  assert.equal(tracked.length, 0);
  const post = await nl.confirm(at('/api/newsletter/confirm', t, 'POST'));
  assert.equal(post.status, 200);
  assert.match(await post.text(), /You are subscribed/);
  assert.equal(sender.contacts.get('a@example.com'), 'subscribed');
  assert.deepEqual(tracked, [['sign_up', { method: 'newsletter' }, { clientId: '1.2', distinctId: 'v1' }, { posthog: { apiKey: 'phc_test' } }]]);
});

test('confirm refuses a tampered, expired or unsubscribe token', async () => {
  const { nl, sender, tracked } = setup();
  const t = await token('confirm', { e: 'a@example.com' });
  const tampered = `${t.slice(0, -2)}${t.endsWith('AA') ? 'BB' : 'AA'}`;
  const old = await token('confirm', { e: 'a@example.com' }, { now: Date.now() - 120_000 });
  const wrong = await token('unsubscribe', { e: 'a@example.com' });
  for (const bad of [tampered, old, wrong, '']) {
    const res = await nl.confirm(at('/api/newsletter/confirm', bad, 'POST'));
    assert.equal(res.status, 400);
  }
  assert.equal(sender.contacts.size + tracked.length, 0);
});

test('confirm of a reader who stopped all mail subscribes nothing and sends no sign_up', async () => {
  const { nl, sender, tracked } = setup();
  sender.suppressed.add('a@example.com');
  const res = await nl.confirm(at('/api/newsletter/confirm', await token('confirm', { e: 'a@example.com' }), 'POST'));
  assert.match(await res.text(), /not subscribed/);
  assert.equal(tracked.length, 0);
});

test('confirm still subscribes when analytics fails or simple-ab-testing is absent', async (t) => {
  quiet(t, 'warn');
  const failing = setup({ tracking: { trackServer: async () => { throw new TypeError('bad event'); } } });
  const tok = await token('confirm', { e: 'a@example.com' });
  assert.equal((await failing.nl.confirm(at('/c', tok, 'POST'))).status, 200);
  assert.equal(failing.sender.contacts.get('a@example.com'), 'subscribed');
  // Left out: no module is imported by name, and sign_up is skipped quietly.
  const absent = setup({ tracking: undefined });
  assert.equal((await absent.nl.confirm(at('/c', tok, 'POST'))).status, 200);
  assert.equal(absent.sender.contacts.get('a@example.com'), 'subscribed');
});

test('one token sends sign_up once; a fresh sign-up and a retry after a partial failure each count', async (t) => {
  quiet(t);
  const store = memoryStore();
  const a = setup({ store });
  const b = setup({ store, sender: a.sender });
  const tracked = () => a.tracked.length + b.tracked.length;
  const t1 = await token('confirm', { e: 'a@example.com' });
  await Promise.all([a.nl.confirm(at('/c', t1, 'POST')), b.nl.confirm(at('/c', t1, 'POST'))]);
  await a.nl.confirm(at('/c', t1, 'POST'));
  assert.equal(tracked(), 1, 'racing and repeated posts of one token');
  await a.nl.unsubscribe(at('/u', await token('unsubscribe', { e: 'a@example.com' }), 'POST'));
  await b.nl.confirm(at('/c', await token('confirm', { e: 'a@example.com', c: 'again' }), 'POST'));
  assert.equal(tracked(), 2, 'a fresh sign-up after unsubscribing');
  assert.equal(a.sender.contacts.get('a@example.com'), 'subscribed');
  // The list write half-done, then failing: nothing counted until the retry succeeds.
  const c = setup();
  const confirmContact = c.sender.confirmContact;
  c.sender.confirmContact = async (email) => { c.sender.contacts.set(email, 'subscribed'); throw new Error('topic update failed'); };
  const t3 = await token('confirm', { e: 'z@example.com' });
  assert.equal((await c.nl.confirm(at('/c', t3, 'POST'))).status, 502);
  assert.equal(c.tracked.length, 0);
  c.sender.confirmContact = confirmContact;
  assert.equal((await c.nl.confirm(at('/c', t3, 'POST'))).status, 200);
  assert.equal(c.tracked.length, 1);
});

test('a Resend confirm whose topic write failed recovers on retry, with one sign_up', async (t) => {
  quiet(t);
  let topicWrites = 0;
  const inSegment = new Set();
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === 'GET') return Response.json({ id: 'c1', unsubscribed: false });
    if (init.method === 'POST' && path.endsWith('/segments/seg_1')) {
      if (inSegment.has(path)) return Response.json({ message: 'already in segment' }, { status: 409 });
      inSegment.add(path);
      return Response.json({ id: 'c1' });
    }
    if (init.method === 'PATCH') return ++topicWrites === 1 ? Response.json({}, { status: 500 }) : Response.json({ id: 'c1' });
    return Response.json({}, { status: 400 });
  };
  const { nl, tracked } = setup({ sender: resendSender({ apiKey: 'k', segmentId: 'seg_1', topicId: 'top_1', fetch }) });
  const tok = await token('confirm', { e: 'a@example.com' });
  assert.equal((await nl.confirm(at('/c', tok, 'POST'))).status, 502);
  assert.equal(tracked.length, 0);
  assert.equal((await nl.confirm(at('/c', tok, 'POST'))).status, 200);
  assert.equal(topicWrites, 2);
  assert.equal(tracked.length, 1);
});

test('confirm reports a sender failure', async (t) => {
  quiet(t);
  const { nl, sender, tracked } = setup();
  sender.confirmContact = async () => { throw new Error('down'); };
  assert.equal((await nl.confirm(at('/c', await token('confirm', { e: 'a@example.com' }), 'POST'))).status, 502);
  assert.equal(tracked.length, 0);
});

test('unsubscribe GET shows a button; POST and RFC 8058 one-click both unsubscribe', async () => {
  const { nl, sender } = setup();
  for (const body of [undefined, 'List-Unsubscribe=One-Click']) {
    await sender.confirmContact('a@example.com');
    const t = await token('unsubscribe', { e: 'a@example.com' });
    const get = await nl.unsubscribe(at('/api/newsletter/unsubscribe', t));
    assert.match(await get.text(), /<button type="submit">Unsubscribe/);
    assert.equal(sender.contacts.get('a@example.com'), 'subscribed');
    const post = await nl.unsubscribe(at('/api/newsletter/unsubscribe', t, 'POST', body));
    assert.equal(post.status, 200);
    assert.equal(sender.contacts.has('a@example.com'), false);
  }
});

test('unsubscribe refuses a confirm token and other methods', async () => {
  const { nl, sender } = setup();
  await sender.confirmContact('a@example.com');
  assert.equal((await nl.unsubscribe(at('/u', await token('confirm', { e: 'a@example.com' }), 'POST'))).status, 400);
  assert.equal((await nl.unsubscribe(at('/u', 'x', 'PUT'))).status, 405);
  assert.equal(sender.contacts.get('a@example.com'), 'subscribed');
});

test('personalize gives a signed one-click link and the RFC 8058 headers', async () => {
  const { nl, sender } = setup();
  const { unsubscribeUrl, headers } = await personalizer({ siteUrl: 'https://example.com', secret })('a@example.com');
  assert.ok(unsubscribeUrl.startsWith('https://example.com/api/newsletter/unsubscribe?token='));
  assert.deepEqual(headers, { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  await sender.confirmContact('a@example.com');
  await nl.unsubscribe(new Request(unsubscribeUrl, { method: 'POST', body: 'List-Unsubscribe=One-Click' }));
  assert.equal(sender.contacts.size, 0);
  assert.ok(UNSUBSCRIBE_TTL >= 30 * 86_400);
  assert.throws(() => personalizer({ siteUrl: 'http://example.com', secret }), /https/);
  assert.throws(() => personalizer({ siteUrl: 'https://example.com', secret: 'short' }), /NEWSLETTER_SECRET/);
});

test('names and addresses are escaped in pages', async () => {
  const { nl } = setup({ siteName: 'A<b>' });
  const res = await nl.unsubscribe(at('/u', await token('unsubscribe', { e: 'a@example.com' })));
  assert.match(await res.text(), /A&#60;b&#62;/);
});

test('with tracking left out, an installed simple-ab-testing package is never loaded', async (t) => {
  const { mkdir, writeFile, rm } = await import('node:fs/promises');
  const pkg = new URL('../node_modules/@eriksjaastad/simple-ab-testing/', import.meta.url);
  await mkdir(pkg, { recursive: true });
  t.after(() => rm(pkg, { recursive: true, force: true }));
  await writeFile(new URL('package.json', pkg), JSON.stringify({ name: '@eriksjaastad/simple-ab-testing', type: 'module', exports: { './server': './server.js' } }));
  await writeFile(new URL('server.js', pkg), 'globalThis.__simpleAbTestingLoaded = true;\nexport async function trackServer() { globalThis.__simpleAbTestingCalled = true; return "sent"; }\n');
  const { nl } = setup({ tracking: undefined });
  const tok = await token('confirm', { e: 'b@example.com', c: 'cid' });
  assert.equal((await nl.confirm(at('/c', tok, 'POST'))).status, 200);
  assert.equal(globalThis.__simpleAbTestingLoaded, undefined);
  assert.equal(globalThis.__simpleAbTestingCalled, undefined);
});
