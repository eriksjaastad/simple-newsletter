import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resendSender, fakeSender, senderFromEnv, RESEND_API, UNSUBSCRIBE_PLACEHOLDER } from '../src/senders.js';

function fakeFetch(reply = () => json({ id: 'x' })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body), signal: init.signal });
    return reply(url, calls.length);
  };
  return { fetch, calls };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const resend = (fetch, extra = {}) => resendSender({ apiKey: 're_test', segmentId: 'seg_1', topicId: 'top_1', fetch, ...extra });

test('Resend contact calls use the contacts, segment and topic endpoints', async () => {
  const replies = { 2: { id: 'c1', unsubscribed: false }, 3: { object: 'list', has_more: false, data: [{ id: 'seg_other' }] } };
  const { fetch, calls } = fakeFetch((url, n) => json(replies[n] ?? { id: 'x' }));
  const s = resend(fetch);
  await s.addContact('a+b@example.com');
  assert.deepEqual(await s.confirmContact('a+b@example.com'), { suppressed: false, added: true });
  await s.removeContact('a+b@example.com');
  const c = `${RESEND_API}/contacts/a%2Bb%40example.com`;
  assert.deepEqual(calls.map((x) => [x.method, x.url]), [
    ['POST', `${RESEND_API}/contacts`],
    ['GET', c],
    ['GET', `${c}/segments?limit=100`],
    ['POST', `${c}/segments/seg_1`],
    ['PATCH', `${c}/topics`],
    ['DELETE', `${c}/segments/seg_1`],
  ]);
  assert.deepEqual(calls[0].body, { email: 'a+b@example.com' });
  assert.equal(calls[3].body, undefined);
  assert.deepEqual(calls[4].body, [{ id: 'top_1', subscription: 'opt_in' }]);
});

test('Resend confirm of a reader already on the list re-opts in the topic and reports not added', async () => {
  const replies = { 1: { id: 'c1', unsubscribed: false }, 2: { object: 'list', has_more: true, data: [{ id: 'seg_a' }] },
    3: { object: 'list', has_more: false, data: [{ id: 'seg_1' }] } };
  const { fetch, calls } = fakeFetch((url, n) => json(replies[n] ?? { id: 'x' }));
  assert.deepEqual(await resend(fetch).confirmContact('a@example.com'), { suppressed: false, added: false });
  assert.deepEqual(calls.map((x) => x.method), ['GET', 'GET', 'GET', 'PATCH']);
  assert.match(calls[2].url, /segments\?limit=100&after=seg_a$/);
  assert.equal(calls[0].headers.authorization, 'Bearer re_test');
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test('Resend leaves a contact who unsubscribed from all mail alone and says so', async () => {
  const { fetch, calls } = fakeFetch(() => json({ id: 'c1', unsubscribed: true }));
  assert.deepEqual(await resend(fetch).confirmContact('a@example.com'), { suppressed: true, added: false });
  assert.equal(calls.length, 1);
});

test('Resend replies that are cut off or missing fields throw instead of succeeding', async () => {
  const cut = () => new Response('{"id":', { status: 200 });
  await assert.rejects(resend(fakeFetch(cut).fetch).sendMail({ from: 'f', to: 't', subject: 's', html: 'h' }), SyntaxError);
  await assert.rejects(resend(fakeFetch(() => json({})).fetch).sendMail({ from: 'f', to: 't', subject: 's', html: 'h' }), /no id/);
  await assert.rejects(resend(fakeFetch(() => json({})).fetch).sendBroadcast({ from: 'f', subject: 's', html: 'h' }), /no id/);
  await assert.rejects(resend(fakeFetch(() => json({ id: 'c1' })).fetch).confirmContact('a@example.com'), /unsubscribed flag/);
  await assert.rejects(resend(fakeFetch(() => json({ data: [] })).fetch).countContacts(), /malformed/);
  const pages = [json({ has_more: true, data: [{ id: 'c1' }] }), new Response('{"data":[', { status: 200 })];
  await assert.rejects(resend(fakeFetch((url, n) => pages[n - 1]).fetch).countContacts(), SyntaxError);
  const failing = [json({ has_more: true, data: [{ id: 'c1' }] }), json({}, 500)];
  await assert.rejects(resend(fakeFetch((url, n) => failing[n - 1]).fetch).countContacts(), /HTTP 500/);
  assert.deepEqual(await resend(fakeFetch(() => json({ has_more: false, data: [] })).fetch).countContacts(), { count: 0, ids: [] });
});

test('Resend treats an existing contact and an already-removed one as done', async () => {
  const s = resend(fakeFetch(() => json({ message: 'exists' }, 409)).fetch);
  await s.addContact('a@example.com');
  const gone = resend(fakeFetch(() => json({}, 404)).fetch);
  await gone.removeContact('a@example.com');
});

test('Resend failures throw with the status and never the key', async () => {
  const s = resend(fakeFetch(() => json({ message: 'bad' }, 422)).fetch);
  await assert.rejects(s.confirmContact('a@example.com'), (err) => {
    assert.match(err.message, /HTTP 422/);
    assert.doesNotMatch(err.message, /re_test/);
    return true;
  });
  await assert.rejects(resend(fakeFetch(() => json({}, 404)).fetch).addContact('a@example.com'), /HTTP 404/);
});

test('Resend sendMail posts one recipient with the headers', async () => {
  const { fetch, calls } = fakeFetch(() => json({ id: 'em_1' }));
  const out = await resend(fetch).sendMail({ from: 'News <n@example.com>', to: 'a@example.com', subject: 'Hi',
    html: '<p>x</p>', text: 'x', headers: { 'List-Unsubscribe': '<https://e.com/u>' } });
  assert.deepEqual(out, { id: 'em_1' });
  assert.equal(calls[0].url, `${RESEND_API}/emails`);
  assert.deepEqual(calls[0].body, { from: 'News <n@example.com>', to: ['a@example.com'], subject: 'Hi',
    html: '<p>x</p>', text: 'x', headers: { 'List-Unsubscribe': '<https://e.com/u>' } });
});

test('Resend sendBroadcast creates and sends to the segment, with its own unsubscribe link', async () => {
  const { fetch, calls } = fakeFetch(() => json({ id: 'bc_1' }));
  const out = await resend(fetch).sendBroadcast({ from: 'n@example.com', subject: 'Issue 1',
    html: `<a href="${UNSUBSCRIBE_PLACEHOLDER}">Unsubscribe</a>`, text: `Unsubscribe: ${UNSUBSCRIBE_PLACEHOLDER}`, name: 'issue-1' });
  assert.deepEqual(out, { id: 'bc_1' });
  assert.equal(calls[0].url, `${RESEND_API}/broadcasts`);
  assert.deepEqual(calls[0].body, { segment_id: 'seg_1', topic_id: 'top_1', from: 'n@example.com', subject: 'Issue 1',
    html: '<a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>', text: 'Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}',
    name: 'issue-1', send: true });
});

test('Resend list calls need a segment and a topic id', async () => {
  const s = resendSender({ apiKey: 'k', fetch: fakeFetch().fetch });
  await assert.rejects(s.confirmContact('a@example.com'), /NEWSLETTER_SEGMENT_ID/);
  await assert.rejects(s.removeContact('a@example.com'), /NEWSLETTER_SEGMENT_ID/);
  const noTopic = resendSender({ apiKey: 'k', segmentId: 'seg_1', fetch: fakeFetch().fetch });
  await assert.rejects(noTopic.confirmContact('a@example.com'), /NEWSLETTER_TOPIC_ID/);
  await assert.rejects(noTopic.sendBroadcast({ from: 'f', subject: 's', html: 'h' }), /NEWSLETTER_TOPIC_ID/);
  assert.throws(() => resendSender({ apiKey: '' }), /RESEND_API_KEY/);
});

test('Resend countContacts walks every page', async () => {
  const pages = [
    { has_more: true, data: [{ id: 'c1' }, { id: 'c2' }] },
    { has_more: false, data: [{ id: 'c3' }] },
  ];
  const { fetch, calls } = fakeFetch((url, n) => json({ object: 'list', ...pages[n - 1] }));
  assert.deepEqual(await resendSender({ apiKey: 'k', fetch }).countContacts(), { count: 3, ids: ['c1', 'c2', 'c3'] });
  assert.equal(calls[0].url, `${RESEND_API}/contacts?limit=100`);
  assert.equal(calls[1].url, `${RESEND_API}/contacts?limit=100&after=c2`);
  assert.equal(calls[0].method, 'GET');
});

test('fake sender keeps contacts and sends a broadcast per confirmed reader', async () => {
  const s = fakeSender();
  await s.addContact('a@example.com');
  await s.addContact('b@example.com');
  assert.deepEqual(await s.confirmContact('b@example.com'), { suppressed: false, added: true });
  assert.deepEqual(await s.confirmContact('b@example.com'), { suppressed: false, added: false });
  s.suppressed.add('c@example.com');
  assert.deepEqual(await s.confirmContact('c@example.com'), { suppressed: true, added: false });
  await s.addContact('d@example.com');
  await s.confirmContact('d@example.com');
  s.suppressed.add('d@example.com'); // stopped all mail after confirming
  s.contacts.delete('a@example.com');
  const out = await s.sendBroadcast({ from: 'n@example.com', subject: 'S', html: `x ${UNSUBSCRIBE_PLACEHOLDER}`,
    personalize: async (to) => ({ unsubscribeUrl: `https://e.com/u?${to}`, headers: { 'X-To': to } }) });
  assert.equal(out.count, 1);
  assert.deepEqual(s.sent, [{ from: 'n@example.com', to: 'b@example.com', subject: 'S',
    html: 'x https://e.com/u?b@example.com', text: undefined, headers: { 'X-To': 'b@example.com' } }]);
  assert.deepEqual(await s.countContacts(), { count: 2, ids: ['b@example.com', 'd@example.com'] });
});

test('senderFromEnv picks Resend by default, the fake on request, and refuses others', () => {
  assert.equal(senderFromEnv({ RESEND_API_KEY: 'k' }).name, 'resend');
  assert.equal(senderFromEnv({ NEWSLETTER_SENDER: 'fake' }).name, 'fake');
  assert.throws(() => senderFromEnv({ NEWSLETTER_SENDER: 'ses' }), /unknown NEWSLETTER_SENDER/);
});
