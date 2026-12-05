import type { Sender } from './senders.js';
export type { Sender, Mail, Broadcast, FakeSender } from './senders.js';
export { resendSender, fakeSender, senderFromEnv, UNSUBSCRIBE_PLACEHOLDER } from './senders.js';
export { signToken, verifyToken } from './tokens.js';

export interface Store {
  /** The count after adding one; the key expires ttlSeconds after it was first set. */
  incr(key: string, ttlSeconds: number): Promise<number>;
}
export interface Limits { perIpPerDay: number; perEmailPerDay: number; perDay: number }
export declare const DEFAULT_LIMITS: Readonly<Limits>;
/** In-memory store; per process only, so production needs a shared one. */
export declare function memoryStore(opts?: { now?: () => number }): Store;

export declare const TURNSTILE_VERIFY: string;
export declare const CONFIRM_TTL: number;
export declare const UNSUBSCRIBE_TTL: number;
/** Unsubscribe link and RFC 8058 headers per reader, for senders that mail each reader. */
export declare function personalizer(opts: { siteUrl: string; secret: string; path?: string; now?: () => number }):
  (email: string) => Promise<{ unsubscribeUrl: string; headers: Record<string, string> }>;
export declare function normalizeEmail(value: unknown): string | null;
export declare function escapeHtml(value: unknown): string;

export interface NewsletterOptions {
  /** https origin the links in mail point at (NEWSLETTER_SITE_URL); never taken from the request. */
  siteUrl: string;
  siteName: string;
  /** e.g. "Site <news@site.com>" (NEWSLETTER_FROM), on the site's own domain. */
  from: string;
  /** NEWSLETTER_SECRET, 32+ characters. */
  secret: string;
  /** TURNSTILE_SECRET_KEY. */
  turnstileSecret: string;
  sender: Sender;
  /** Required: a shared store in production; memoryStore() counts per process only. */
  store: Store;
  limits?: Limits;
  paths?: { confirm?: string; unsubscribe?: string };
  /** A module with trackServer (e.g. simple-ab-testing's server module) to send sign_up; leave out or null for none. */
  tracking?: { trackServer: (...args: any[]) => Promise<unknown> } | null;
  /** Passed to simple-ab-testing's trackServer as its options. */
  analytics?: { ga4?: { measurementId: string; apiSecret: string }; posthog?: { apiKey: string; host?: string } };
  fetch?: typeof fetch;
  now?: () => number;
}
export interface Handlers {
  /** POST email + Turnstile token: unconfirmed contact and a confirm mail. */
  subscribe(request: Request): Promise<Response>;
  /** GET: a confirm button page. POST: join the list and send sign_up. */
  confirm(request: Request): Promise<Response>;
  /** GET: an unsubscribe button page. POST (button or RFC 8058 one-click): leave the list. */
  unsubscribe(request: Request): Promise<Response>;
}
export declare function newsletter(opts: NewsletterOptions): Handlers;
export declare function newsletterFromEnv(env: Record<string, string | undefined> | undefined, overrides: Partial<NewsletterOptions> & { store: Store }): Handlers;
