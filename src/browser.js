// Browser side: wire a plain HTML sign-up form to the site's subscribe route. The form
// holds an email input named "email" and a Cloudflare Turnstile widget, which adds its
// token as the hidden "cf-turnstile-response" field. No tracking of its own: visitor ids
// are sent only if the site passes them (simple-ab-testing's visitorIds), so the server can
// join the sign_up event to this visitor.

export const MESSAGES = Object.freeze({
  ok: 'Almost done: check your inbox and click the link to confirm.',
  bad_email: 'Please check the email address.',
  turnstile: 'Please complete the check and try again.',
  busy: 'Too many sign-ups right now. Please try again tomorrow.',
  error: 'Something went wrong. Please try again later.',
});

/**
 * Send the form with fetch instead of a page load and say how it went in a live region
 * (an element with data-newsletter-status, made a polite status region here).
 * Returns a function that removes the listener.
 * @param {HTMLFormElement} form
 * @param {{ endpoint?: string, ids?: () => { clientId?: string, distinctId?: string },
 *   messages?: Partial<typeof MESSAGES>, fetch?: typeof fetch,
 *   turnstile?: { reset(widget?: string | Element): void }, widget?: string | Element }} [opts]
 *   widget: the Turnstile widget id or container to reset; defaults to the form's .cf-turnstile
 */
export function signupForm(form, opts = {}) {
  const { endpoint = form.action, ids, fetch = globalThis.fetch } = opts;
  const messages = { ...MESSAGES, ...opts.messages };
  const status = form.querySelector('[data-newsletter-status]');
  status?.setAttribute('role', 'status');
  status?.setAttribute('aria-live', 'polite');
  // A <button> with no type submits too.
  const buttons = () => form.querySelectorAll('button:not([type]), button[type="submit"], input[type="submit"]');
  const say = (text) => { if (status) status.textContent = text; };
  let busy = false; // a double click must not spend the single-use Turnstile token twice

  async function onSubmit(event) {
    event.preventDefault();
    if (busy) return 'pending';
    busy = true;
    for (const b of buttons()) b.disabled = true;
    form.setAttribute('aria-busy', 'true');
    let code = 'error';
    try {
      const body = {
        email: form.elements.email?.value ?? '',
        'cf-turnstile-response': form.elements['cf-turnstile-response']?.value ?? '',
      };
      const visitor = ids?.() ?? {};
      if (visitor.clientId) body.client_id = visitor.clientId;
      if (visitor.distinctId) body.distinct_id = visitor.distinctId;
      const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      const known = data.error !== 'ok' && Object.hasOwn(messages, data.error ?? '');
      code = res.ok && data.ok === true ? 'ok' : known ? data.error : 'error';
    } catch {
      code = 'error'; // offline, blocked or a throwing ids(): the message below says so
    } finally {
      say(messages[code]);
      if (code === 'ok') form.reset();
      // A Turnstile token works once, so every attempt needs a fresh one: reset this
      // form's widget, not the first one on the page.
      (opts.turnstile ?? globalThis.turnstile)?.reset(opts.widget ?? form.querySelector('.cf-turnstile') ?? undefined);
      for (const b of buttons()) b.disabled = false;
      form.removeAttribute('aria-busy');
      busy = false;
    }
    return code;
  }

  form.addEventListener('submit', onSubmit);
  return () => form.removeEventListener('submit', onSubmit);
}
