# simple-newsletter

A newsletter for your website: a sign-up form, double opt-in, one-click unsubscribe and a
command to send each issue. It's plain web-standard JavaScript with no runtime
dependencies, and it's written so that you, or the AI agent helping you, can set it up in
an afternoon.

## Before you start: what you need

Every account below has to exist before step 1, so set them all up first and nobody gets
stuck halfway. Prices and limits were checked on 2026-12-05; follow the links for today's
numbers. Setup times are rough guesses for someone doing it the first time.

| Account | What it's for | Cost and main free-tier limit | Rough setup time |
| --- | --- | --- | --- |
| **A domain** you control, served over `https` | Your site's address; Resend sends from it | Not free: a yearly fee at any registrar (skip if you have one) | 10 minutes, plus waiting for DNS |
| **[Vercel](https://vercel.com)** | Hosts the site and the newsletter's server route | Free Hobby plan: 1,000,000 function calls and 100 GB transfer a month ([pricing](https://vercel.com/pricing), [Hobby plan](https://vercel.com/docs/plans/hobby)); **Hobby is for personal or non-commercial use only** ([terms, "Hobby Plan"](https://vercel.com/legal/terms#hobby-plan)); a site that sells needs Pro ($20 per developer seat a month) | 5 minutes |
| **[Resend](https://resend.com)**, with your domain verified | Sends the confirm mails and the newsletter, and keeps the list | Free plan: 100 emails a day, 3,000 a month, 1,000 contacts, 3 domains ([pricing](https://resend.com/pricing)) | 15 minutes, plus waiting for the DNS records to verify |
| **[Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/)** | The bot check on the sign-up form | Free: up to 20 widgets, no cap on checks ([plans](https://developers.cloudflare.com/turnstile/plans/)) | 5 minutes |
| **[Upstash Redis](https://upstash.com)**, through the Vercel Marketplace | Counters for the daily send budget | Free plan: 500,000 commands and 10 GB transfer a month, 1 database ([pricing](https://upstash.com/pricing/redis)); a sign-up uses under 10 commands | 5 minutes |
| **[PostHog](https://posthog.com)** and/or **[GA4](https://analytics.google.com)**, *only if* you want a `sign_up` event through [simple-ab-testing](https://github.com/eriksjaastad/simple-ab-testing) | Counting sign-ups in your analytics | PostHog: 1,000,000 events a month free ([pricing](https://posthog.com/pricing)). GA4: free standard tier; check [Google's limits](https://support.google.com/analytics/answer/9267744) | 10 to 15 minutes each |

You also need **Node.js 18.17 or later** (`engines` in `package.json`).

What to set up in each:

- **Resend:** add your domain and add the DNS records Resend shows; create a
  **full-access** API key (a sending-only key can send mail but cannot manage contacts or
  broadcasts); create a **segment** and a **topic** for the site's list (set the topic's
  default subscription to opt in).
- **Cloudflare Turnstile:** a free Cloudflare account (your site does not have to be on
  Cloudflare); add a widget for your domain. It gives you a site key for the page and a
  secret key for the server.
- **Upstash, the easy way:** in your Vercel project, open the Storage tab (or Marketplace
  → Upstash), create an Upstash Redis database and connect it to the project. Vercel can
  manage the Upstash account for you, so there is no separate sign-up, and the
  connection variables land in your project. Vercel's Redis integrations name them
  `KV_REST_API_URL` and `KV_REST_API_TOKEN` (kept from the retired Vercel KV); confirm
  the names in your project's Settings → Environment Variables. Redeploy before they
  apply, and `vercel env pull` brings them to your machine. Check the plan Vercel offers
  when you create it. (Sources:
  [Vercel Redis](https://vercel.com/docs/redis),
  [Vercel Marketplace storage](https://vercel.com/docs/marketplace-storage),
  [Upstash's Vercel guide](https://upstash.com/docs/redis/howto/vercelintegration).)

## What you get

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
  function such as the one in the companion
  [simple-ab-testing](https://github.com/eriksjaastad/simple-ab-testing) package.
- **Resend behind a swappable sender interface**, so another mail service is a new sender
  object, not a rewrite of your routes.

The server handlers take a standard `Request` and return a `Response`. They are written
for Vercel functions and other runtimes with the Fetch API and Web Crypto (Node 18.17+,
edge runtimes); a classic Node HTTP server needs a small adapter to `Request`.

## For AI agents

Hello, agent. Your human has probably said something like "set this up, what do you need
from me?" Here is the split. You do the code; your human does the sign-ups and handles
the keys. Work through it in this order and run each check before moving on.

**Secrets never go in code, in the repository or in this chat.** They go in the
environment: the Vercel project's Settings → Environment Variables, `vercel env add NAME`
run in your human's own terminal, or a secrets manager such as Doppler. Ask your human to
put them there, not to paste them to you. Ids, the site URL and the site key are not
secret.

### What you do

1. **Install** the package (see [Install](#install)).
   Check: `node -e "import('@eriksjaastad/simple-newsletter/server').then((m) => console.log(typeof m.newsletterFromEnv))"`
   prints `function`.
2. **Write the Vercel function** from [Quick start step 1](#1-the-server-route-a-vercel-function),
   and set the non-secret variables: `NEWSLETTER_SITE_URL`, `NEWSLETTER_SITE_NAME`,
   `NEWSLETTER_FROM` (an address on the verified domain), `NEWSLETTER_SEGMENT_ID` and
   `NEWSLETTER_TOPIC_ID` (see [Configuration](#configuration)).
3. **Add the form** from [Quick start step 2](#2-the-form) with your human's Turnstile
   site key.
4. **Add the privacy line** from [Quick start step 3](#3-the-privacy-page) to the site's
   privacy page.
5. **Run the site's own build and tests.** (This package's tests live in its repository,
   not in `node_modules`; run `npm test` there if you change the package itself.)

### What you ask your human for, in order

1. **A Resend account, and the domain verified** by adding the DNS records Resend shows.
   Check: the domain shows as verified in Resend's dashboard.
2. **A full-access Resend API key**, added to the environment as `RESEND_API_KEY`.
   Check: `npx newsletter-count`, run with the key in the environment (see
   [Running the commands](#running-the-commands-with-your-secrets)), prints
   `contacts: N across 1 key (alert at 800)` and exits 0. A sending-only key fails here.
3. **A segment and a topic** in Resend (topic default subscription: opt in), and their
   ids, which you set as `NEWSLETTER_SEGMENT_ID` and `NEWSLETTER_TOPIC_ID`.
   Check: write a small `test.html` containing `{{unsubscribe_url}}`, then run
   `npx newsletter-send --subject "Test" --html test.html` with the variables in the
   environment. It prints `Dry run: would send ...` and exits 0. A dry run makes no
   network call, so it proves the settings are present, not that the ids are right; the
   test sign-up below proves that.
4. **A Cloudflare Turnstile widget** for the domain: the site key (for the form) and the
   secret key, added to the environment as `TURNSTILE_SECRET_KEY`.
5. **Upstash Redis from the Vercel Marketplace**, connected to the project (see
   [Before you start](#before-you-start-what-you-need)).
   Check: `KV_REST_API_URL` and `KV_REST_API_TOKEN` appear in the project's environment
   variables.
6. **A signing secret** of at least 32 characters, added as `NEWSLETTER_SECRET`. Your
   human can make one with `openssl rand -base64 32` and paste it straight into Vercel.
7. **A redeploy**, so the new variables apply.
   Check: `curl -i https://YOUR-SITE/api/newsletter/subscribe` returns `405` with
   `{"error":"method"}`. A `500` means the function failed at startup, usually a missing
   or too-short variable; the Vercel function log has a line containing `simple-newsletter:`
   that names it.
   Check: `curl -i -X POST -H 'content-type: application/json' -d '{"email":"not-an-address"}' https://YOUR-SITE/api/newsletter/subscribe`
   returns `400` with `{"error":"bad_email"}`.
8. **A test sign-up** with your human's own address, through the real form.
   Check: the form says "Almost done: check your inbox and click the link to confirm.",
   a confirm mail arrives, its link opens a page with a "Yes, subscribe me" button, and
   pressing it shows "You are subscribed". The contact is now in the segment in Resend.
   If the form reports a problem instead, the reply tells you where to look:
   `403 turnstile` (site key and secret key don't match, or the widget's hostname is
   wrong), `503 unavailable` (Turnstile or the Redis store failed; the log says which),
   `502 unavailable` (Resend refused; the log has Resend's status).

9. **Optional: analytics**, only if your human wants the `sign_up` event. It needs both
   halves, or the event is silently skipped:
   - **Browser:** the page must load GA4 and/or PostHog, and the form must send the
     visitor's ids. Install [simple-ab-testing](https://github.com/eriksjaastad/simple-ab-testing)
     and change the form's script to
     `signupForm(form, { ids: () => visitorIds() })`, with `visitorIds` imported from
     `@eriksjaastad/simple-ab-testing` (pass `visitorIds({ posthog })` if PostHog comes
     from its npm package rather than `window.posthog`).
   - **Server:** pass its server module as `tracking` and its options as `analytics` (see
     [Analytics](#analytics-optional)); your human adds the PostHog or GA4 keys to the
     environment.

   Check: a test sign-up confirmed through the real form shows a `sign_up` event in
   PostHog or GA4. A sign-up without ids (for example with an ad blocker) still confirms;
   only the event is skipped.

When all of that passes, the site is ready. The first real issue goes out with
`newsletter-send ... --send`; see [Known limits](#known-limits) for the one thing to check
in it.

## Install

```sh
npm install github:eriksjaastad/simple-newsletter#v0.3.0
```

The package has two entry points:

- `@eriksjaastad/simple-newsletter` (browser): `signupForm`, `MESSAGES`
- `@eriksjaastad/simple-newsletter/server`: `newsletterFromEnv`, `newsletter`, `personalizer`,
  `memoryStore`, `resendSender`, `fakeSender`, `senderFromEnv`, `signToken`,
  `verifyToken`, `normalizeEmail`, `escapeHtml` and constants

TypeScript declarations ship in `src/*.d.ts`.

## Quick start

### 1. The server route (a Vercel function)

```js
// api/newsletter/[action].js
import { newsletterFromEnv } from '@eriksjaastad/simple-newsletter/server';

const env = process.env;

// The send budget's counter store: one method, incr(key, ttlSeconds), returning the
// count after adding one. This one uses Upstash Redis over its REST API, with the
// variables the Vercel Marketplace integration adds. The package puts the site's host
// in front of every key, so several sites can share one database.
const store = {
  async incr(key, ttlSeconds) {
    const res = await fetch(`${env.KV_REST_API_URL}/pipeline`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.KV_REST_API_TOKEN}` },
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

`KV_REST_API_URL` and `KV_REST_API_TOKEN` are read by this example, not by the package.
A standalone Upstash database (made on upstash.com, not through Vercel) calls them
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; use whichever names your project
has. Any store with the same `incr` contract works.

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
  import { signupForm } from '@eriksjaastad/simple-newsletter';
  signupForm(document.querySelector('form[action="/api/newsletter/subscribe"]'));
</script>
```

With a bundler the bare import works as written. A static site with no build step can
copy `node_modules/@eriksjaastad/simple-newsletter/src/browser.js` (it has no imports) into
its public folder and import it by path, or map the name with an import map.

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

Secrets come from the environment: the host's environment variables or a secrets manager
such as Doppler (`doppler run -- ...`). Nothing is read from files, and no secret belongs
in code.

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

The store's variables (`KV_REST_API_URL`, `KV_REST_API_TOKEN` in the example) are read by
your route, not by the package.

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

- Pass `tracking` as any object with a `trackServer` function (simple-ab-testing's
  `@eriksjaastad/simple-ab-testing/server` module has this shape).
- Leave `tracking` out, or pass `null`, and no event is sent. The package never imports
  an analytics module by name on its own.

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
- On 2026-12-05, Resend's free plan allowed 100 emails a day and 3,000 a month (confirm
  mails count) and 1,000 contacts per account. Check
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

### Running the commands with your secrets

The commands do not read `.env` files, so put the variables in the environment when you
run them. With a secrets manager: `doppler run -- npx newsletter-count`. With the file
`vercel env pull` wrote (Node 20.6 or later):
`node --env-file=.env.local node_modules/@eriksjaastad/simple-newsletter/bin/newsletter-count.js`
(use the file name `vercel env pull` reported).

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

## Tell us what you think

Did it work for you? Did your agent get stuck somewhere? Please
[open an issue](https://github.com/eriksjaastad/simple-newsletter/issues) and tell us,
whether you like it or not. Both kinds help.

Pull requests are welcome too. Please keep the package free of runtime dependencies, add
a test for any change in behavior, and run `npm test` before opening one.

## License

[MIT](LICENSE)
