// The send budget for mail anyone can trigger (SITE-STANDARD: forms that send mail get
// Turnstile and a daily budget). Counters live in a store with one method:
//   incr(key, ttlSeconds) -> Promise<number>  the count after adding one; the key expires
//                                              ttlSeconds after it was first set
// The store is required, so nobody gets per-instance limits by accident. memoryStore()
// lasts as long as the process: right for tests and one long-lived server, but on
// serverless each instance and cold start counts on its own. Production on Vercel needs
// a shared store: the sites' one Upstash Redis database (INCR, then EXPIRE key ttl NX).

export const DEFAULT_LIMITS = Object.freeze({
  perIpPerDay: 5,
  perEmailPerDay: 2, // so a stranger cannot fill someone's inbox with confirm mails
  perDay: 50, // half of Resend's free 100 mails a day, leaving room for the site's other mail
});

const DAY = 86_400;

/** store.incr, refusing anything but a count of 1 or more, so a broken store cannot lift the caps. */
export async function count(store, key, ttlSeconds) {
  const n = await store.incr(key, ttlSeconds);
  if (!Number.isInteger(n) || n < 1) throw new Error(`site-newsletter: budget store gave ${typeof n} instead of a count`);
  return n;
}

/** An in-memory store: fine for one long-lived process and for tests. */
export function memoryStore({ now = () => Date.now() } = {}) {
  const counts = new Map(); // key -> { n, until }
  return {
    async incr(key, ttlSeconds) {
      const t = now();
      for (const [k, v] of counts) if (v.until <= t) counts.delete(k);
      const entry = counts.get(key) ?? { n: 0, until: t + ttlSeconds * 1000 };
      entry.n++;
      counts.set(key, entry);
      return entry.n;
    },
  };
}

/**
 * Count one send against each cap; returns the name of the first cap passed, or null.
 * The per-IP and per-address counters always count, so a flood stays counted; the site's
 * daily counter counts only attempts both let through, so one flood cannot use up the
 * day for everyone else.
 * @param {{ ip: string, emailKey: string }} who
 * @param {{ store: { incr(key: string, ttl: number): Promise<number> }, limits?: object, now?: number }} opts
 */
export async function spend({ ip, emailKey }, { store, limits = DEFAULT_LIMITS, now = Date.now() }) {
  const day = new Date(now).toISOString().slice(0, 10);
  const narrow = [
    ['perIpPerDay', `newsletter:ip:${ip}:${day}`],
    ['perEmailPerDay', `newsletter:email:${emailKey}:${day}`],
  ];
  const counts = await Promise.all(narrow.map(([, k]) => count(store, k, DAY)));
  const over = narrow.find(([name], i) => counts[i] > limits[name]);
  if (over) return over[0];
  return (await count(store, `newsletter:day:${day}`, DAY)) > limits.perDay ? 'perDay' : null;
}
