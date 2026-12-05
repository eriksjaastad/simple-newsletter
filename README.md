# site-newsletter

Newsletter sign-up for a site: a form helper, double opt-in, one-click unsubscribe and a
command that sends a newsletter, behind a swappable mail sender (Resend now; another
service such as Amazon SES later is a new sender and a change of `NEWSLETTER_SENDER`).
Zero runtime dependencies; runs in Node 18.17+ and web-standard runtimes.

- **`signupForm(form)`** (browser) posts an email and a Turnstile token to the site's
  subscribe route and reports the result in a live region.
- **`newsletterFromEnv()`** (server) gives three handlers that take a `Request` and return
  a `Response`: `subscribe`, `confirm` and `unsubscribe`.
- **`newsletter-send`** sends a newsletter to the confirmed list; a dry run unless `--send`.
- **`newsletter-count`** counts contacts across sites' Resend keys and alerts at 800.

## Install

```
npm install ../site-newsletter
```

## How it works

1. **Sign up.** The form posts the email and Turnstile token to `subscribe`. The server
   checks the address, verifies the token with Cloudflare, spends from the send budget,
   adds the contact as unconfirmed and mails a confirm link signed with
   `NEWSLETTER_SECRET` (valid 2 days).
2. **Confirm.** The link opens a page with a button (mail scanners open links, so a GET
   never changes anything). The button joins the contact to the site's list and sends
   the `sign_up` event (`method: newsletter`) through site-tracking, if it is installed,
   once per confirm link however often it is pressed.
3. **Unsubscribe.** A signed link (valid a year) opens a page with a button, and mail apps
   can unsubscribe in one click (RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post`).
   Resend broadcasts use Resend's own per-reader link and page instead; the site's topic
   makes that page stop this site's newsletter only. Resend's docs do not say whether
   broadcasts carry one-click `List-Unsubscribe` headers: check the first real issue's
   headers ("Show original" in Gmail).

The send budget caps confirm mails per IP (5), per address (2) and per site (50) each day.
Its counters live in a store you pass: `{ incr(key, ttlSeconds) }`, returning the count
after adding one. `memoryStore()` counts per process, so on Vercel each instance and cold
start would start again at zero: production needs a shared store (Redis or a database
row per key; see step 3).

### Resend's model

Contacts belong to the whole Resend account, and every key of the account sees all of
them. A site's list is a **segment** (Resend's new name for an audience) plus a **topic**:
confirming joins the segment and opts in to the topic; our unsubscribe leaves the segment;
broadcasts go to the segment with the topic. A reader who chose "unsubscribe from all" on
Resend's page is never re-subscribed by a later sign-up; the confirm page says so.

The key must be **full access**: a sending-access key can send mail but cannot manage
contacts or broadcasts. Resend's free plan has 1,000 contacts per account and 100
transactional mails a day; confirm mails count toward the 100.

## Per-site steps

1. In Resend (the account that already sends for the site's domain), create a segment
   and a topic for the site (default subscription: opt in), and a **full-access** API key.
2. In the site's Doppler project (`prd`, and `stg` for previews):
   - `RESEND_API_KEY`: the key from step 1
   - `NEWSLETTER_SECRET`: 32+ random characters (`openssl rand -base64 32`)
   - `TURNSTILE_SECRET_KEY` (and the site key in the page): a Turnstile widget for the domain
   - `NEWSLETTER_SEGMENT_ID`, `NEWSLETTER_TOPIC_ID`: from step 1
   - `NEWSLETTER_FROM`: e.g. `Site <news@site.com>`, on the site's own domain
   - `NEWSLETTER_SITE_URL`: e.g. `https://site.com`; links in mail use it, never the request's host
   - `NEWSLETTER_SITE_NAME`: the name readers know the site by
   - for `sign_up`: `GA4_MEASUREMENT_ID`, `GA4_API_SECRET`, `POSTHOG_KEY`, as site-tracking uses them
3. Install this package (and site-tracking, for `sign_up`) and add three Vercel functions:

   ```js
   // api/newsletter/[action].js
   import * as tracking from 'site-tracking/server';
   import { newsletterFromEnv } from 'site-newsletter/server';

   const env = process.env;

   // The send budget's shared store, here Upstash Redis over its REST API
   // (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Doppler). A site with
   // Postgres can keep a counter row per key instead.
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
       return incr.result; // the package refuses anything but a count of 1 or more
     },
   };

   const nl = newsletterFromEnv(env, {
     store,
     tracking,
     analytics: {
       ga4: {
         measurementId: env.GA4_MEASUREMENT_ID,
         apiSecret: env.GA4_API_SECRET,
       },
       posthog: { apiKey: env.POSTHOG_KEY },
     },
   });
   const handlers = { subscribe: nl.subscribe, confirm: nl.confirm, unsubscribe: nl.unsubscribe };
   const route = (request) => {
     const action = new URL(request.url).pathname.replace(/\/+$/, '').split('/').pop();
     return (handlers[action] ?? (() => new Response('Not found', { status: 404 })))(request);
   };

   export const GET = route;
   export const POST = route;
   ```

   The routes are `/api/newsletter/subscribe`, `/confirm` and `/unsubscribe`; pass
   `paths` to change the last two. Passing `tracking` is the sure way to send
   `sign_up`; without it the package tries to import site-tracking itself.
4. Add the form:

   ```html
   <form action="/api/newsletter/subscribe" method="post">
     <label for="nl-email">Email</label>
     <input id="nl-email" name="email" type="email" autocomplete="email" required>
     <div class="cf-turnstile" data-sitekey="TURNSTILE_SITE_KEY"></div>
     <button type="submit">Subscribe</button>
     <p data-newsletter-status></p>
   </form>
   <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
   <script type="importmap">
     { "imports": { "site-newsletter": "/vendor/site-newsletter/browser.js",
                    "site-tracking": "/vendor/site-tracking/browser.js" } }
   </script>
   <script type="module">
     import { signupForm } from 'site-newsletter';
     import { visitorIds } from 'site-tracking';
     signupForm(document.querySelector('form[action="/api/newsletter/subscribe"]'), { ids: visitorIds });
   </script>
   ```
   A site with a bundler can drop the import map. A static site with no build copies
   the browser files into its static folder at deploy (`site-newsletter/src/browser.js`
   alone; site-tracking's `src/browser.js` with its `src/events.js`) under `/vendor/`.
5. Add to the privacy page: *"If you sign up for the newsletter, we keep your email
   address to send it, through Resend, and Cloudflare Turnstile checks the sign-up form
   for bots. Every newsletter has a link to unsubscribe, which takes you off the list."*

## Sending a newsletter

Write the issue as HTML (and optionally text) with `{{unsubscribe_url}}` where each
reader's unsubscribe link goes, then:

```
doppler run -- npx newsletter-send --subject "Issue 1" --html issue-1.html
doppler run -- npx newsletter-send --subject "Issue 1" --html issue-1.html --send
```

The first is a dry run that checks the input and sends nothing.

## Contact count

```
newsletter-count SITE_A_RESEND_KEY SITE_B_RESEND_KEY
```

For the daily job, export each site's key from its Doppler project into a named
variable and run the command, e.g. once a day:

```
SITE_A_RESEND_KEY=$(doppler secrets get RESEND_API_KEY -p site-a -c prd --plain) \
SITE_B_RESEND_KEY=$(doppler secrets get RESEND_API_KEY -p site-b -c prd --plain) \
npx newsletter-count SITE_A_RESEND_KEY SITE_B_RESEND_KEY
```

and send its output wherever alerts go when it exits 2 (or 1). Where the job runs is a
portfolio choice, not part of this package.

It names environment variables holding each site's key (default `RESEND_API_KEY`). A contact
behind two keys of one account counts once, and unconfirmed contacts count, as they do
on Resend's plan. It prints the total, and at 800 or more an
`ALERT:` line with exit code 2, for a daily job; a failed count exits 1.

## Development

```
npm test
```

Tests use `node:test` and never touch the network: `fetch` and the sender are injected.

## License

MIT
