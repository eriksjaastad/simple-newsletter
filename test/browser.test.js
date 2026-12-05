import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signupForm, MESSAGES } from '../src/browser.js';

// Just enough of a form for the helper: elements, a status region, a submit button.
function fakeForm({ email = 'a@example.com', token = 'tok' } = {}) {
  const attrs = (el) => Object.assign(el, { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } });
  const status = attrs({ textContent: '' });
  const button = { disabled: false };
  let handler;
  const form = attrs({
    action: '/api/newsletter/subscribe',
    elements: { email: { value: email }, 'cf-turnstile-response': { value: token } },
    resets: 0,
    reset() { this.resets++; },
    querySelector: (sel) => (sel === '[data-newsletter-status]' ? status : button),
    addEventListener: (type, fn) => { handler = fn; },
    removeEventListener: () => { handler = null; },
    submit: () => handler({ preventDefault() {} }),
  });
  return { form, status, button, handler: () => handler };
}

function reply(body, status = 200) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify(body), { status }); };
  return { fetch, calls };
}

test('a successful sign-up posts email, token and visitor ids and says to check the inbox', async () => {
  const { form, status } = fakeForm();
  const { fetch, calls } = reply({ ok: true });
  let resets = 0;
  signupForm(form, { fetch, ids: () => ({ clientId: '1.2', distinctId: 'v1' }), turnstile: { reset: () => resets++ } });
  assert.equal(status.attrs.role, 'status');
  assert.equal(status.attrs['aria-live'], 'polite');
  assert.equal(await form.submit(), 'ok');
  assert.deepEqual(calls, [{ url: '/api/newsletter/subscribe',
    body: { email: 'a@example.com', 'cf-turnstile-response': 'tok', client_id: '1.2', distinct_id: 'v1' } }]);
  assert.equal(status.textContent, MESSAGES.ok);
  assert.equal(form.resets, 1);
  assert.equal(resets, 1);
  assert.equal(form.attrs['aria-busy'], undefined);
});

test('each refusal shows its own message and keeps the form filled', async () => {
  for (const [error, code, http] of [['bad_email', 'bad_email', 400], ['turnstile', 'turnstile', 403], ['busy', 'busy', 429], ['other', 'error', 502]]) {
    const { form, status, button } = fakeForm();
    signupForm(form, { fetch: reply({ error }, http).fetch, turnstile: { reset() {} } });
    assert.equal(await form.submit(), code);
    assert.equal(status.textContent, MESSAGES[code]);
    assert.equal(form.resets, 0);
    assert.equal(button.disabled, false);
  }
});

test('a network failure is reported, not thrown, and sends no ids unless given', async () => {
  const { form, status } = fakeForm();
  const calls = [];
  signupForm(form, { fetch: async (u, init) => { calls.push(JSON.parse(init.body)); throw new TypeError('offline'); } });
  assert.equal(await form.submit(), 'error');
  assert.equal(status.textContent, MESSAGES.error);
  assert.deepEqual(Object.keys(calls[0]), ['email', 'cf-turnstile-response']);
});
