// The mail sender behind the newsletter. Every sender has the same six methods, so
// moving from Resend to another service (Amazon SES later) is a new sender here and a
// change of NEWSLETTER_SENDER, not a rebuild of the sites.
//
// Resend's model (resend.com/docs, checked 2026-12): contacts belong to the whole Resend
// team, not to one list, and every API key of the team sees all of them. A site's list is
// a segment plus a topic: a contact joins the segment and opts in to the topic when it
// confirms, and leaves the segment when it unsubscribes here. Broadcasts go out with the
// topic, so Resend's own unsubscribe page opts a reader out of this site only. The
// contact's global `unsubscribed` flag ("unsubscribe from all") is never changed: clearing
// it would restart other sites' mail the reader stopped, so such a contact is reported
// as suppressed instead.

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
  const need = (value, name) => {
    if (!value) throw new TypeError(`site-newsletter: ${name} is not set`);
    return value;
  };
  const needSegment = () => encodeURIComponent(need(segmentId, 'NEWSLETTER_SEGMENT_ID'));
  const needTopic = () => need(topicId, 'NEWSLETTER_TOPIC_ID');
  async function call(method, path, body, { ok = [] } = {}) {
    const res = await fetch(`${RESEND_API}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (ok.includes(res.status)) return null;
    // A 2xx body that will not parse throws: a cut-off reply is a failure, not an empty one.
    if (res.ok) return res.status === 204 ? {} : res.json();
    const detail = await res.text().catch(() => '');
    throw new Error(`site-newsletter: Resend ${method} ${path.split('?')[0]} gave HTTP ${res.status} ${detail.slice(0, 200)}`);
  }
  const contact = (email) => `/contacts/${encodeURIComponent(email)}`;
  const idOf = (reply, what) => {
    if (typeof reply?.id !== 'string' || !reply.id) throw new Error(`site-newsletter: Resend ${what} reply has no id`);
    return { id: reply.id };
  };
  async function inSegment(email) {
    let after;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(PAGE), ...(after && { after }) });
      const { data, has_more } = await call('GET', `${contact(email)}/segments?${query}`);
      if (!Array.isArray(data) || typeof has_more !== 'boolean') throw new Error('site-newsletter: Resend segment list reply is malformed');
      if (data.some((seg) => seg?.id === segmentId)) return true;
      if (!has_more || !data.length) return false;
      after = data[data.length - 1].id;
    }
    throw new Error('site-newsletter: contact segment list did not end');
  }
  return {
    name: 'resend',
    // An unconfirmed contact is one outside the site's segment. 409: it already exists,
    // perhaps on another site's list, which is fine.
    async addContact(email) { await call('POST', '/contacts', { email }, { ok: [409] }); },
    // added: whether the contact just joined, so a repeat confirm sends no second sign_up.
    async confirmContact(email) {
      const segment = needSegment();
      const topic = needTopic();
      const found = await call('GET', contact(email));
      if (typeof found?.unsubscribed !== 'boolean') throw new Error('site-newsletter: Resend contact reply has no unsubscribed flag');
      if (found.unsubscribed) return { suppressed: true, added: false };
      const member = await inSegment(email);
      if (!member) await call('POST', `${contact(email)}/segments/${segment}`);
      // Every time: a returning reader may have opted out of the topic on Resend's page.
      await call('PATCH', `${contact(email)}/topics`, [{ id: topic, subscription: 'opt_in' }]);
      return { suppressed: false, added: !member };
    },
    // 404: already gone, so unsubscribing twice succeeds.
    async removeContact(email) { await call('DELETE', `${contact(email)}/segments/${needSegment()}`, undefined, { ok: [404] }); },
    async sendMail({ from, to, subject, html, text, headers }) {
      return idOf(await call('POST', '/emails', { from, to: [to], subject, html, text, headers }), 'email');
    },
    // Resend makes each recipient's unsubscribe link from its placeholder and runs the
    // unsubscribe page itself, so `personalize` (for per-recipient senders) is not used.
    // The topic makes that page opt the reader out of this site only.
    async sendBroadcast({ from, subject, html, text, name }) {
      const fill = (s) => s?.replaceAll(UNSUBSCRIBE_PLACEHOLDER, '{{{RESEND_UNSUBSCRIBE_URL}}}');
      const body = { segment_id: need(segmentId, 'NEWSLETTER_SEGMENT_ID'), topic_id: needTopic(), from, subject,
        html: fill(html), text: fill(text), name, send: true };
      return idOf(await call('POST', '/broadcasts', body), 'broadcast');
    },
    // Every contact of the team, confirmed or not: Resend's free plan counts them all.
    // Returns the ids too, so a count over several sites' keys can drop the duplicates
    // that keys of one team share.
    async countContacts() {
      const ids = [];
      let after;
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = new URLSearchParams({ limit: String(PAGE), ...(after && { after }) });
        const { data, has_more } = await call('GET', `/contacts?${query}`);
        if (!Array.isArray(data) || typeof has_more !== 'boolean') throw new Error('site-newsletter: Resend contact list reply is malformed');
        for (const c of data) {
          if (typeof c?.id !== 'string') throw new Error('site-newsletter: Resend contact list reply is malformed');
          ids.push(c.id);
        }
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
  const suppressed = new Set(); // emails that unsubscribed from all mail
  const sent = [];
  let next = 0;
  const send = (mail) => { sent.push(mail); return { id: `fake-${++next}` }; };
  return {
    name: 'fake',
    contacts,
    suppressed,
    sent,
    async addContact(email) { if (!contacts.has(email)) contacts.set(email, 'pending'); },
    async confirmContact(email) {
      if (suppressed.has(email)) return { suppressed: true, added: false };
      const added = contacts.get(email) !== 'subscribed';
      contacts.set(email, 'subscribed');
      return { suppressed: false, added };
    },
    async removeContact(email) { contacts.delete(email); },
    async sendMail(mail) { return send(mail); },
    async sendBroadcast({ from, subject, html, text, personalize }) {
      if (!personalize) throw new TypeError('site-newsletter: a per-recipient broadcast needs personalize');
      let count = 0;
      for (const [to, status] of contacts) {
        if (status !== 'subscribed' || suppressed.has(to)) continue;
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
