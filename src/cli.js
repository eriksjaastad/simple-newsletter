// The two commands, as functions so tests can run them with a fake sender. bin/ holds
// the thin wrappers. Keys come from the environment (doppler run -- ...), never flags.

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { senderFromEnv, UNSUBSCRIBE_PLACEHOLDER } from './senders.js';
import { personalizer } from './server.js';

export const ALERT_AT = 800; // Resend's free plan holds 1,000 contacts per account

const SEND_HELP = `Usage: newsletter-send --subject TEXT --html FILE [--text FILE] [--name TEXT] [--send]

Sends a newsletter to the site's confirmed list. Without --send it only checks the
input and prints what it would send. The HTML (and text) must contain
${UNSUBSCRIBE_PLACEHOLDER} where each reader's unsubscribe link goes.
Environment: NEWSLETTER_FROM, NEWSLETTER_SENDER (default resend), RESEND_API_KEY,
NEWSLETTER_SEGMENT_ID, NEWSLETTER_TOPIC_ID; NEWSLETTER_SITE_URL and NEWSLETTER_SECRET
for senders that mail each reader themselves.`;

const COUNT_HELP = `Usage: newsletter-count [--alert-at N] [ENV_NAME ...]

Counts the contacts behind each Resend key named (environment variable names, default
RESEND_API_KEY), counting a contact once when keys share an account. Prints an ALERT
line and exits 2 at ${ALERT_AT} or more in total; exits 1 if any count fails.`;

/**
 * newsletter-send. Returns the exit code.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {{ out?: (s: string) => void, err?: (s: string) => void, sender?: object }} [io]
 */
export async function sendMain(argv, env, { out = console.log, err = console.error, sender } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: {
      subject: { type: 'string' }, html: { type: 'string' }, text: { type: 'string' }, name: { type: 'string' },
      send: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } }));
  } catch (e) {
    err(`${e.message}\n\n${SEND_HELP}`);
    return 1;
  }
  if (values.help) { out(SEND_HELP); return 0; }
  const { subject } = values;
  const from = env.NEWSLETTER_FROM;
  if (!subject || !values.html) { err(SEND_HELP); return 1; }
  if (!from || /[\r\n]/.test(from + subject)) { err('newsletter-send: NEWSLETTER_FROM and --subject are required, one line each'); return 1; }
  try {
    const html = await readFile(values.html, 'utf8');
    const text = values.text ? await readFile(values.text, 'utf8') : undefined;
    for (const [label, body] of [['HTML', html], ['text', text]]) {
      if (body !== undefined && !body.includes(UNSUBSCRIBE_PLACEHOLDER)) {
        err(`newsletter-send: the ${label} has no ${UNSUBSCRIBE_PLACEHOLDER}; every newsletter needs an unsubscribe link`);
        return 1;
      }
    }
    const mailer = sender ?? senderFromEnv(env);
    mailer.checkBroadcast();
    // Resend makes its own unsubscribe links; any other sender mails each reader and
    // needs ours, so its settings are checked before a dry run says all is well.
    const personalize = mailer.name === 'resend' ? undefined
      : personalizer({ siteUrl: env.NEWSLETTER_SITE_URL, secret: env.NEWSLETTER_SECRET });
    const summary = `"${subject}" from ${from} through ${mailer.name}`;
    if (!values.send) {
      out(`Dry run: would send ${summary} (${html.length} characters of HTML${text ? ', with text' : ''}). Nothing sent; add --send to send.`);
      return 0;
    }
    const { id, count } = await mailer.sendBroadcast({ from, subject, html, text, name: values.name, personalize });
    out(`Sent ${summary}: ${id}${count === undefined ? '' : ` to ${count} readers`}`);
    return 0;
  } catch (e) {
    err(`newsletter-send: ${e.message}`);
    return 1;
  }
}

/**
 * newsletter-count. Returns the exit code: 0 under the alert, 2 at or over it, 1 on failure.
 * @param {{ out?: Function, err?: Function, makeSender?: (apiKey: string) => object }} [io]
 */
export async function countMain(argv, env, { out = console.log, err = console.error, makeSender } = {}) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
      'alert-at': { type: 'string', default: String(ALERT_AT) }, help: { type: 'boolean', default: false } } }));
  } catch (e) {
    err(`${e.message}\n\n${COUNT_HELP}`);
    return 1;
  }
  if (values.help) { out(COUNT_HELP); return 0; }
  const alertAt = Number(values['alert-at']);
  if (!Number.isInteger(alertAt) || alertAt < 1) { err('newsletter-count: --alert-at must be a whole number'); return 1; }
  const names = positionals.length ? positionals : ['RESEND_API_KEY'];
  const make = makeSender ?? ((apiKey) => senderFromEnv({ ...env, NEWSLETTER_SENDER: 'resend', RESEND_API_KEY: apiKey }));
  const ids = new Set();
  for (const name of names) {
    if (!env[name]) { err(`newsletter-count: ${name} is not set`); return 1; }
    try {
      for (const id of (await make(env[name]).countContacts()).ids) ids.add(id);
    } catch (e) {
      err(`newsletter-count: counting ${name} failed: ${e.message}`);
      return 1;
    }
  }
  out(`contacts: ${ids.size} across ${names.length} key${names.length === 1 ? '' : 's'} (alert at ${alertAt})`);
  if (ids.size < alertAt) return 0;
  out(`ALERT: ${ids.size} newsletter contacts, at or over ${alertAt}. Resend's free plan stops at 1,000 per account; plan the next tier or the move to another sender.`);
  return 2;
}
