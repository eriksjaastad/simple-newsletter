// The mail sender behind the newsletter. Every sender has the same six methods, so
// moving from Resend to another service (Amazon SES later) is a new sender here and a
// change of NEWSLETTER_SENDER, not a rebuild of the sites.
//
// Resend's model (resend.com/docs, checked 2026-12): contacts belong to the whole Resend
// team, not to one list, and every API key of the team sees all of them. A site's list is
// a segment: a contact joins the segment when it confirms and leaves it when it
// unsubscribes. The contact's global `unsubscribed` flag is never touched, because it
// would stop every site's newsletter, not only this one's.

export const RESEND_API = 'https://api.resend.com';
const TIMEOUT_MS = 10_000;
const PAGE = 100; // Resend's largest page
const MAX_PAGES = 1000; // 100,000 contacts: far past any plan this package serves

/**
 * The Resend sender. Needs a full-access API key: a sending-access key can send mail but
 * not manage contacts or broadcasts.
 * @param {{ apiKey: string, segmentId?: string, topicId?: string, fetch?: typeof fetch,
 *   timeoutMs?: number }} opts
 */
export function resendSender({ apiKey, segmentId, topicId, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  if (!apiKey) throw new TypeError('site-newsletter: RESEND_API_KEY is not set');
  const needSegment = () => {
    if (!segmentId) throw new TypeError('site-newsletter: NEWSLETTER_SEGMENT_ID is not set');
    return encodeURIComponent(segmentId);
  };
  async function call(method, path, body, { ok = [] } = {}) {
    const res = await fetch(`${RESEND_API}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok || ok.includes(res.status)) return res.status === 204 ? {} : res.json().catch(() => ({}));
    const detail = await res.text().catch(() => '');
    throw new Error(`site-newsletter: Resend ${method} ${path.split('?')[0]} gave HTTP ${res.status} ${detail.slice(0, 200)}`);
  }
  const contact = (email) => `/contacts/${encodeURIComponent(email)}`;
  return {
    name: 'resend',
    // An unconfirmed contact is one outside the site's segment. 409: it already exists,
    // perhaps on another site's list, which is fine.
    async addContact(email) { await call('POST', '/contacts', { email }, { ok: [409] }); },
    async confirmContact(email) { await call('POST', `${contact(email)}/segments/${needSegment()}`); },
    // 404: already gone, so unsubscribing twice succeeds.
    async removeContact(email) { await call('DELETE', `${contact(email)}/segments/${needSegment()}`, undefined, { ok: [404] }); },
    async sendMail({ from, to, subject, html, text, headers }) {
      const { id } = await call('POST', '/emails', { from, to: [to], subject, html, text, headers });
      return { id };
    },
    // Resend makes each recipient's unsubscribe link from its placeholder and runs the
    // unsubscribe page itself, so `personalize` (for per-recipient senders) is not used.
    // With a topic, that page opts the reader out of this site's topic only.
    async sendBroadcast({ from, subject, html, text, name }) {
      const fill = (s) => s?.replaceAll(UNSUBSCRIBE_PLACEHOLDER, '{{{RESEND_UNSUBSCRIBE_URL}}}');
      const body = { segment_id: needSegment(), from, subject, html: fill(html), text: fill(text), name, send: true };
      if (topicId) body.topic_id = topicId;
      const { id } = await call('POST', '/broadcasts', body);
      return { id };
    },
    // Every contact of the team, confirmed or not: Resend's free plan counts them all.
    // Returns the ids too, so a count over several sites' keys can drop the duplicates
    // that keys of one team share.
    async countContacts() {
      const ids = [];
      let after;
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = new URLSearchParams({ limit: String(PAGE), ...(after && { after }) });
        const { data = [], has_more } = await call('GET', `/contacts?${query}`);
        for (const c of data) ids.push(c.id);
        if (!has_more || !data.length) return { count: ids.length, ids };
        after = data[data.length - 1].id;
      }
      throw new Error(`site-newsletter: more than ${PAGE * MAX_PAGES} contacts; count stopped`);
    },
  };
}

/** The text a newsletter puts where each reader's unsubscribe link goes. */
export const UNSUBSCRIBE_PLACEHOLDER = '{{unsubscribe_url}}';

/**
 * An in-memory sender for tests and local runs. It sends a broadcast one mail per
 * confirmed contact, the way a per-recipient sender (SES) would, using `personalize`.
 */
export function fakeSender() {
  const contacts = new Map(); // email -> 'pending' | 'subscribed'
  const sent = [];
  let next = 0;
  const send = (mail) => { sent.push(mail); return { id: `fake-${++next}` }; };
  return {
    name: 'fake',
    contacts,
    sent,
    async addContact(email) { if (!contacts.has(email)) contacts.set(email, 'pending'); },
    async confirmContact(email) { contacts.set(email, 'subscribed'); },
    async removeContact(email) { contacts.delete(email); },
    async sendMail(mail) { return send(mail); },
    async sendBroadcast({ from, subject, html, text, personalize }) {
      if (!personalize) throw new TypeError('site-newsletter: a per-recipient broadcast needs personalize');
      let count = 0;
      for (const [to, status] of contacts) {
        if (status !== 'subscribed') continue;
        const { unsubscribeUrl, headers } = await personalize(to);
        const fill = (s) => s?.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubscribeUrl);
        send({ from, to, subject, html: fill(html), text: fill(text), headers });
        count++;
      }
      return { id: `fake-broadcast-${++next}`, count };
    },
    async countContacts() { return { count: contacts.size, ids: [...contacts.keys()] }; },
  };
}

/**
 * The sender NEWSLETTER_SENDER names: 'resend' (the default) or 'fake'.
 * @param {Record<string, string | undefined>} [env]
 * @param {{ fetch?: typeof fetch }} [opts]
 */
export function senderFromEnv(env = process.env, opts = {}) {
  const name = env.NEWSLETTER_SENDER || 'resend';
  if (name === 'resend') {
    return resendSender({ apiKey: env.RESEND_API_KEY, segmentId: env.NEWSLETTER_SEGMENT_ID,
      topicId: env.NEWSLETTER_TOPIC_ID, ...opts });
  }
  if (name === 'fake') return fakeSender();
  throw new TypeError(`site-newsletter: unknown NEWSLETTER_SENDER ${name}`);
}
