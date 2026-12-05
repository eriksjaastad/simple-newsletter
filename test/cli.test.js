import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendMain, countMain, ALERT_AT } from '../src/cli.js';
import { fakeSender, resendSender, verifyToken, UNSUBSCRIBE_PLACEHOLDER } from '../src/server.js';

const secret = 'test-secret-that-is-at-least-32-characters';
const env = { NEWSLETTER_FROM: 'Example <news@example.com>', NEWSLETTER_SITE_URL: 'https://example.com', NEWSLETTER_SECRET: secret };
function io(extra = {}) {
  const lines = { out: [], err: [] };
  return { lines, out: (s) => lines.out.push(s), err: (s) => lines.err.push(s), ...extra };
}
const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
async function files(html = `<p>Hi</p><a href="${UNSUBSCRIBE_PLACEHOLDER}">Unsubscribe</a>`, text) {
  const dir = await mkdtemp(join(tmpdir(), 'simple-newsletter-'));
  dirs.push(dir);
  await writeFile(join(dir, 'a.html'), html);
  if (text !== undefined) await writeFile(join(dir, 'a.txt'), text);
  return dir;
}

async function readers() {
  const sender = fakeSender();
  for (const e of ['a@example.com', 'b@example.com']) { await sender.addContact(e); await sender.confirmContact(e); }
  await sender.addContact('pending@example.com');
  return sender;
}

test('newsletter-send is a dry run by default and sends nothing', async () => {
  const dir = await files();
  const sender = await readers();
  sender.sendBroadcast = async () => { throw new Error('must not send'); };
  const run = io({ sender });
  assert.equal(await sendMain(['--subject', 'Issue 1', '--html', join(dir, 'a.html')], env, run), 0);
  assert.match(run.lines.out[0], /^Dry run: would send "Issue 1" from Example <news@example.com> through fake/);
  assert.match(run.lines.out[0], /Nothing sent; add --send/);
});

test('newsletter-send --send mails each confirmed reader with a one-click unsubscribe', async () => {
  const dir = await files(undefined, `Hi. Unsubscribe: ${UNSUBSCRIBE_PLACEHOLDER}`);
  const sender = await readers();
  const run = io({ sender });
  const code = await sendMain(['--subject', 'Issue 1', '--html', join(dir, 'a.html'), '--text', join(dir, 'a.txt'), '--send'], env, run);
  assert.equal(code, 0, run.lines.err.join('\n'));
  assert.match(run.lines.out[0], /^Sent "Issue 1".*to 2 readers$/);
  assert.deepEqual(sender.sent.map((m) => m.to), ['a@example.com', 'b@example.com']);
  for (const mail of sender.sent) {
    const url = mail.headers['List-Unsubscribe'].slice(1, -1);
    assert.equal(mail.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.ok(mail.html.includes(url) && mail.text.includes(url));
    assert.deepEqual(await verifyToken(new URL(url).searchParams.get('token'), 'unsubscribe', { secret }), { e: mail.to });
  }
});

test('newsletter-send --send through Resend creates one broadcast with Resend\'s link', async () => {
  const dir = await files();
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return Response.json({ id: 'bc_1' }); };
  const sender = resendSender({ apiKey: 're_test', segmentId: 'seg_1', topicId: 'top_1', fetch });
  const run = io({ sender });
  assert.equal(await sendMain(['--subject', 'Issue 1', '--html', join(dir, 'a.html'), '--send'], env, run), 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.html, /\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}/);
  assert.match(run.lines.out[0], /: bc_1$/);
});

test('newsletter-send refuses a newsletter without an unsubscribe link, and bad input', async () => {
  const dir = await files('<p>no link</p>');
  const run = io({ sender: fakeSender() });
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'a.html'), '--send'], env, run), 1);
  assert.match(run.lines.err[0], /no \{\{unsubscribe_url\}\}/);
  assert.equal(await sendMain(['--html', join(dir, 'a.html')], env, io()), 1, 'no subject');
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'a.html')], {}, io()), 1, 'no from');
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'missing.html')], env, io()), 1, 'missing file');
  assert.equal(await sendMain(['--bogus'], env, io()), 1);
});

test('newsletter-send dry run fails on settings a real send would miss', async () => {
  const dir = await files();
  const noTopic = io({ sender: resendSender({ apiKey: 'k', segmentId: 'seg_1', fetch: async () => { throw new Error('no network'); } }) });
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'a.html')], env, noTopic), 1);
  assert.match(noTopic.lines.err[0], /NEWSLETTER_TOPIC_ID/);
  const noSecret = io({ sender: fakeSender() });
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'a.html')], { ...env, NEWSLETTER_SECRET: '' }, noSecret), 1);
  assert.match(noSecret.lines.err[0], /NEWSLETTER_SECRET/);
});

test('newsletter-send reports a failed send with exit 1', async () => {
  const dir = await files();
  const sender = fakeSender();
  sender.sendBroadcast = async () => { throw new Error('Resend down'); };
  const run = io({ sender });
  assert.equal(await sendMain(['--subject', 'S', '--html', join(dir, 'a.html'), '--send'], env, run), 1);
  assert.match(run.lines.err[0], /Resend down/);
});

function counter(byKey) {
  return (apiKey) => ({ countContacts: async () => {
    if (byKey[apiKey] instanceof Error) throw byKey[apiKey];
    return { count: byKey[apiKey].length, ids: byKey[apiKey] };
  } });
}
const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test('newsletter-count stays quiet under the line and alerts with exit 2 at 800', async () => {
  const keys = { K_A: 'ka', K_B: 'kb' };
  const under = io({ makeSender: counter({ ka: ids('a', 500), kb: ids('b', 299) }) });
  assert.equal(await countMain(['K_A', 'K_B'], keys, under), 0);
  assert.deepEqual(under.lines.out, ['contacts: 799 across 2 keys (alert at 800)']);
  const at = io({ makeSender: counter({ ka: ids('a', 500), kb: ids('b', 300) }) });
  assert.equal(await countMain(['K_A', 'K_B'], keys, at), 2);
  assert.match(at.lines.out[1], /^ALERT: 800 newsletter contacts/);
  assert.equal(ALERT_AT, 800);
});

test('newsletter-count counts a contact once when keys share an account', async () => {
  const shared = ids('c', 600);
  const run = io({ makeSender: counter({ ka: shared, kb: shared }) });
  assert.equal(await countMain(['K_A', 'K_B'], { K_A: 'ka', K_B: 'kb' }, run), 0);
  assert.match(run.lines.out[0], /^contacts: 600 /);
});

test('newsletter-count fails with exit 1 on a missing key or a failed count', async () => {
  const run = io({ makeSender: counter({ ka: new Error('HTTP 401') }) });
  assert.equal(await countMain(['K_A'], { K_A: 'ka' }, run), 1);
  assert.match(run.lines.err[0], /counting K_A failed: HTTP 401/);
  assert.doesNotMatch(run.lines.err[0], /ka/);
  const missing = io({ makeSender: counter({}) });
  assert.equal(await countMain([], {}, missing), 1);
  assert.match(missing.lines.err[0], /RESEND_API_KEY is not set/);
  assert.equal(await countMain(['--alert-at', 'x'], { RESEND_API_KEY: 'k' }, io()), 1);
});

test('newsletter-count uses Resend by default', async () => {
  const fetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, auth: init.headers.authorization }); return Response.json({ object: 'list', has_more: false, data: [{ id: 'c1' }] }); };
  try {
    const run = io();
    assert.equal(await countMain(['--alert-at', '1'], { RESEND_API_KEY: 're_x' }, run), 2);
    assert.deepEqual(calls, [{ url: 'https://api.resend.com/contacts?limit=100', auth: 'Bearer re_x' }]);
  } finally {
    globalThis.fetch = fetch;
  }
});
