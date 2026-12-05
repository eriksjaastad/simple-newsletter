# site-newsletter

Newsletter sign-up for a website: a form, double opt-in, one-click unsubscribe and a command
to send each issue, in plain web-standard JavaScript with no runtime dependencies.

What it gives a site:

- **A sign-up form helper** for the browser (`signupForm`) that posts the address with
  `fetch` and reports the result in an accessible live region.
- **Double opt-in.** A sign-up gets a signed confirm link by mail; the address joins the
  list only when the reader presses the button on the confirm page.
- **One-click unsubscribe** (RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post`
  headers) for senders that mail each reader. With Resend, Resend's own unsubscribe link
  and page are used (see [Resend's model](#resends-model)).
- **A Cloudflare Turnstile bot check** on every sign-up.
- **A send budget** that caps confirm mails per IP, per address and per site each day,
  with counters in a store you supply (any shared counter store, such as Upstash Redis).
- **Newsletter broadcasts** from the command line (`newsletter-send`), a dry run unless
  you pass `--send`.
- **A contact-count alert** (`newsletter-count`) for a daily scheduled job.
- **An optional `sign_up` analytics event** on confirmation, through a `trackServer`
  function such as the one in the companion site-tracking package.
- **Resend behind a swappable sender interface**, so another mail service is a new sender
  object, not a rewrite of your routes.

The server handlers take a standard `Request` and return a `Response`. They are written
for Vercel functions and other runtimes with the Fetch API and Web Crypto (Node 18.17+,
edge runtimes); a classic Node HTTP server needs a small adapter to `Request`.

## Requirements

- **Node.js 18.17 or later** (`engines` in `package.json`).
- **A Resend account** with:
  - a verified sending domain,
  - a **full-access** API key (a sending-only key can send mail but cannot manage
    contacts or broadcasts),
  - a **segment** and a **topic** for the site's list (topic default subscription: opt in).
- **A Cloudflare Turnstile widget** for your domain (site key for the page, secret key for
  the server).
- **A shared counter store** for the send budget, such as Upstash Redis or a database
  table. An in-memory store is included for tests and single-process servers only.

## Install

```sh
npm install github:eriksjaastad/site-newsletter
```

The package has two entry points:

- `site-newsletter` (browser): `signupForm`, `MESSAGES`
- `site-newsletter/server`: `newsletterFromEnv`, `newsletter`, `personalizer`,
  `memoryStore`, `resendSender`, `fakeSender`, `senderFromEnv`, `signToken`,
  `verifyToken`, `normalizeEmail`, `escapeHtml` and constants

TypeScript declarations ship in `src/*.d.ts`.

## Quick start

### 1. The server route (a Vercel function)

```js
// api/newsletter/[action].js
import { newsletterFromEnv } from 'site-newsletter/server';

const env = process.env;

// The send budget's counter store: one method, incr(key, ttlSeconds), returning the
// count after adding one. This one uses Upstash Redis over its REST API. The package
// puts the site's host in front of every key, so several sites can share one database.
const store = {
  async incr(key, ttlSeconds) {
    const res = await fetch(`${env.UPSTASH_REDIS_REST_URL}/pipeline`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}` },
      body: JSON.stringify([['INCR', key], ['EXPIRE', key, ttlSeconds, 'NX']]),
    });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    const [incr, expire] = await res.json(); // each { result } or { error }
    if (incr?.error || expire?.error) throw new Error(`Upstash: ${incr?.error ?? expire?.error}`);
    return incr.result; // the package refuses anything but a whole number of 1 or more
  },
};

const nl = newsletterFromEnv(env, {
  store,
  tracking: null, // or a module with trackServer, to send sign_up (see "Analytics")
});

const handlers = { subscribe: nl.subscribe, confirm: nl.confirm, unsubscribe: nl.unsubscribe };
const route = (request) => {
  const action = new URL(request.url).pathname.replace(/\/+$/, '').split('/').pop();
  return (handlers[action] ?? (() => new Response('Not found', { status: 404 })))(request);
};

export const GET = route;
export const POST = route;
```

`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are read by this example, not by
the package. Any store with the same `incr` contract works.

### 2. The form

```html
<form action="/api/newsletter/subscribe" method="post">
  <label for="nl-email">Email</label>
  <input id="nl-email" name="email" type="email" autocomplete="email" required>
  <div class="cf-turnstile" data-sitekey="YOUR_TURNSTILE_SITE_KEY"></div>
  <button type="submit">Subscribe</button>
  <p data-newsletter-status></p>
</form>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<script type="module">
  import { signupForm } from 'site-newsletter';
  signupForm(document.querySelector('form[action="/api/newsletter/subscribe"]'));
</script>
```

With a bundler the bare import works as written. A static site with no build step can
copy `node_modules/site-newsletter/src/browser.js` (it has no imports) into its public
folder and import it by path, or map the name with an import map.

`signupForm(form, options)` options: `endpoint` (defaults to the form's `action`),
`messages` (override any of `ok`, `bad_email`, `turnstile`, `busy`, `error`), `ids`
(a function returning `{ clientId, distinctId }` visitor ids for analytics), `widget`
(the Turnstile widget to reset; defaults to the form's `.cf-turnstile`), and `fetch` /
`turnstile` for tests. It disables the submit buttons while a request is in flight,
resets the Turnstile widget after every attempt (a token works once), clears the form on
success, and returns a function that removes its listener.

Without JavaScript the form still posts, but the reader sees the route's JSON reply.

### 3. The privacy page

Tell readers what happens to their address, for example: *"If you sign up for the
newsletter, we keep your email address to send it, through Resend, and Cloudflare
Turnstile checks the sign-up form for bots. Every newsletter has a link to unsubscribe."*

## Configuration

Secrets come from the environment. A secrets manager such as Doppler is recommended
(`doppler run -- ...`), not required; nothing is read from files.

| Variable | Required | Read by | Meaning |
| --- | --- | --- | --- |
| `NEWSLETTER_SITE_URL` | yes | server | The site's origin, e.g. `https://example.com`. Must be `https` (or `localhost`). Every link in mail is built from it. |
| `NEWSLETTER_SITE_NAME` | yes | server | The name readers know the site by; shown in mail subjects and pages. One line. |
| `NEWSLETTER_FROM` | yes | server, `newsletter-send` | The sender, e.g. `Example <news@example.com>`, on your verified domain. One line. |
| `NEWSLETTER_SECRET` | yes | server | At least 32 characters; signs confirm and unsubscribe links (`openssl rand -base64 32`). Changing it invalidates every outstanding link. |
| `TURNSTILE_SECRET_KEY` | yes | server | Cloudflare Turnstile secret key. |
| `RESEND_API_KEY` | yes, with Resend | server, both CLIs | A full-access Resend API key. |
| `NEWSLETTER_SEGMENT_ID` | yes, with Resend | server, `newsletter-send` | The Resend segment that is the site's list. Needed to confirm, unsubscribe and broadcast. |
| `NEWSLETTER_TOPIC_ID` | yes, with Resend | server, `newsletter-send` | The Resend topic for the site's newsletter. Needed to confirm and broadcast. |
| `NEWSLETTER_SENDER` | no | server, `newsletter-send` | `resend` (default) or `fake` (in-memory, for tests and local runs). |

`newsletter-count` reads `RESEND_API_KEY` by default, or the environment variables you
name on its command line. `newsletter-send` also reads `NEWSLETTER_SITE_URL` and
`NEWSLETTER_SECRET` when the sender is not Resend, to build each reader's unsubscribe link.

Anything passed in the second argument of `newsletterFromEnv(env, overrides)` wins over
the environment. Options without an environment form: `store` (required), `sender`,
`limits`, `paths`, `tracking`, `analytics`, `fetch`, `now`. Use `newsletter(options)` to
pass everything directly; see `src/server.d.ts`.

## Routes and flow

Default paths are `/api/newsletter/subscribe`, `/api/newsletter/confirm` and
`/api/newsletter/unsubscribe`. The subscribe path is whatever your form posts to; pass
`paths: { confirm, unsubscribe }` to change the paths used in links.

1. **`POST subscribe`** with `email` and `cf-turnstile-response` (JSON or form-encoded,
   at most 4 KB). The server normalizes the address, verifies the Turnstile token with
   Cloudflare, spends from the send budget, adds the contact (not yet on the list) and
   mails a confirm link valid for **2 days**. Replies:

   | Status | Body |
   | --- | --- |
   | 200 | `{ "ok": true }` |
   | 400 | `{ "error": "bad_request" }` or `{ "error": "bad_email" }` |
   | 403 | `{ "error": "turnstile" }` |
   | 405 | `{ "error": "method" }` |
   | 429 | `{ "error": "busy" }` (a budget cap was reached) |
   | 502 / 503 | `{ "error": "unavailable" }` (mail service, Turnstile or store failed) |

2. **`GET confirm?token=...`** shows a page with a "Yes, subscribe me" button.
   **`POST confirm?token=...`** (the button) adds the contact to the segment, opts it in
   to the topic and, the first time that token is used, sends the `sign_up` event.
3. **`GET unsubscribe?token=...`** shows a page with an "Unsubscribe" button.
   **`POST unsubscribe?token=...`** (the button, or a mail app's RFC 8058 one-click
   request) removes the contact from the segment. Unsubscribe links are valid for
   **one year**, and unsubscribing twice succeeds.

**Why GET never changes anything:** mail security scanners and link previewers open
every link in a message with GET. If a GET confirmed or unsubscribed, a scanner could
subscribe someone who never clicked, or unsubscribe a reader who wanted the mail. Only
the POST from the button (or a mail client's one-click POST) acts.

The pages are small, unstyled HTML with `noindex`, `no-store` and
`referrer-policy: no-referrer`, so the token in the URL does not leak to other sites.

### Analytics (optional)

When a confirmation succeeds for the first time, the server calls
`tracking.trackServer('sign_up', { method: 'newsletter' }, { clientId, distinctId }, analytics)`.
`clientId` and `distinctId` are whatever the form's `ids` option returned at sign-up; they
travel inside the signed confirm token. `analytics` is passed through unchanged.

- Pass `tracking` as any object with a `trackServer` function (site-tracking's
  `site-tracking/server` module has this shape).
- Pass `tracking: null` to turn the event off.
- If you leave `tracking` out, the package tries `import('site-tracking/server')` and
  skips the event quietly if no such module is installed. Passing it explicitly is the
  reliable choice.

A failed analytics call is logged and never fails the confirmation.

### Resend's model

- Contacts belong to the whole Resend account, and every key on the account sees all of
  them. A site's list is a **segment** plus a **topic**.
- Confirming adds the contact to the segment and opts it in to the topic. This package's
  unsubscribe removes it from the segment.
- Broadcasts go to the segment with the topic, and use Resend's own per-reader
  unsubscribe link and page; the topic makes that page stop this site's newsletter only.
  So with Resend, this package's `/unsubscribe` route is not linked from broadcasts; its
  links are made by `personalizer()` for senders that mail each reader themselves.
- A reader who chose "unsubscribe from all" on Resend's page is never re-subscribed by a
  later sign-up; the confirm page tells them so. The package never clears that flag.
- At the time of writing, Resend's free plan allows 100 transactional mails a day
  (confirm mails count) and a limited number of marketing contacts per account. Check
  [resend.com/pricing](https://resend.com/pricing) for current limits.

### Other mail services

A sender is an object with `name`, `addContact`, `confirmContact`, `removeContact`,
`sendMail`, `checkBroadcast`, `sendBroadcast` and `countContacts` (see
`src/senders.d.ts`). Pass your own as `newsletterFromEnv(env, { store, sender })`.
A sender that mails each reader individually should call the `personalize(email)`
function it receives in `sendBroadcast` to get that reader's unsubscribe URL and RFC 8058
headers; build it with `personalizer({ siteUrl, secret })`.

`NEWSLETTER_SENDER` (and so the CLIs) knows only `resend` and `fake`. To broadcast
through a custom sender, call its `sendBroadcast` from your own script.

## Command-line tools

Both read their keys from the environment, never from flags, and print `--help`.

### `newsletter-send`

```sh
npx newsletter-send --subject "Issue 1" --html issue-1.html [--text issue-1.txt] [--name "Issue 1"]
npx newsletter-send --subject "Issue 1" --html issue-1.html --send
```

Write the issue as HTML (and optionally plain text) with `{{unsubscribe_url}}` where each
reader's unsubscribe link goes; the command refuses a file without it. Without `--send` it
is a **dry run**: it checks the input and configuration and sends nothing. With `--send`
it sends the broadcast to the site's segment and topic immediately. `--name` labels the
broadcast in Resend. Exits 0 on success, 1 on any error.

### `newsletter-count`

```sh
npx newsletter-count [--alert-at N] [ENV_NAME ...]
```

Counts the contacts behind each Resend key named (environment variable names; default
`RESEND_API_KEY`). A contact visible to two keys of one account counts once, and
unconfirmed contacts count, as they do on Resend's plans. It prints the total and:

- exits **0** below the alert line,
- prints an `ALERT:` line and exits **2** at **800** contacts or more (change with
  `--alert-at`),
- exits **1** if any key is missing or any count fails.

Run it daily from your scheduler (cron, a CI schedule, a hosted job) and alert on a
non-zero exit.

## Security notes

- **Signed, expiring tokens.** Confirm and unsubscribe links carry a token of
  base64url(JSON) plus an HMAC-SHA256 signature keyed by `NEWSLETTER_SECRET`, with an
  expiry and a purpose, so an unsubscribe token cannot confirm and the reverse.
  Signatures are checked with Web Crypto's `verify`, which compares in constant time.
  Secrets shorter than 32 characters are refused at startup.
- **Link origin from configuration.** Links in mail are built from
  `NEWSLETTER_SITE_URL`, never from the request's `Host` header, so a forged host cannot
  point confirm links at another site.
- **Input limits.** Addresses are lowercased, capped at 254 characters and may not
  contain spaces, quotes, angle brackets, commas or line breaks, so an address cannot add
  a header or a recipient. Request bodies are capped at 4 KB and tokens at 2 KB. Names and
  addresses are HTML-escaped in mail and pages.
- **Send budget.** By default, each UTC day: 5 confirm mails per IP, 2 per address (so a
  stranger cannot flood someone's inbox) and 50 per site. Per-IP and per-address counters
  always count; the site-wide counter counts only attempts both let through, so one flood
  cannot use up the day for everyone. Override with `limits`. A store that returns
  anything but a whole number of 1 or more is treated as a failure, so a broken store
  cannot lift the caps, and a failed store refuses sign-ups (503) rather than sending.
- **The in-memory store is for tests and one long-lived process only.** On serverless
  platforms every instance and cold start would count from zero, so production needs a
  shared store. The store is a required option, so nobody gets per-instance limits by
  accident.
- **Shared stores across sites.** Every key is prefixed with the site's host (from
  `NEWSLETTER_SITE_URL`), so several sites can share one store without sharing budgets.
  Addresses appear in budget keys only as SHA-256 hashes.
- **Client IP.** The per-IP cap uses the first `X-Forwarded-For` entry, then `X-Real-IP`.
  Run behind a platform that sets `X-Forwarded-For` itself rather than passing on the
  client's value (Vercel does); otherwise a client can forge it, and only the per-address
  and per-site caps hold.
- **Shared Resend accounts.** Every key on a Resend account sees every contact, so keys
  are not a boundary between sites on one account.

## Known limits

- **One-click headers on Resend broadcasts are unverified.** Resend's documentation does
  not say whether broadcasts carry one-click `List-Unsubscribe` headers. Check the headers
  of your first real issue ("Show original" in Gmail).
- **The Resend integration is tested against mocked responses**, written from Resend's
  API documentation (checked December 2026). The test suite never calls the live API; if
  Resend changes its contacts, segments, topics or broadcasts endpoints, a call fails with
  the HTTP status and the start of Resend's reply.
- **`newsletter-count` stops at 100,000 contacts** per key and reports an error.
- **Only Resend ships as a real sender.** The `fake` sender keeps contacts in memory and
  is for tests.
- **The confirm mail's wording and the pages' text are fixed** (English, unstyled); only
  the form's messages can be changed.
- **The budget's day starts at midnight UTC.**

## Development

```sh
npm test
```

Tests use `node:test` and never touch the network: `fetch` and the sender are injected.

## Contributing

Issues and pull requests are welcome. Please keep the package free of runtime
dependencies, add a test for any change in behavior, and run `npm test` before opening a
pull request.

## License

[MIT](LICENSE)
