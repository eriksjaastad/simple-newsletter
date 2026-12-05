// The send budget for mail anyone can trigger (SITE-STANDARD: forms that send mail get
// Turnstile and a daily budget). Counters live in a store with one method:
//   incr(key, ttlSeconds) -> Promise<number>  the count after adding one; the key expires
//                                              ttlSeconds after it was first set
// memoryStore() is the default and lasts as long as the process, so on serverless each
// instance counts on its own. Production needs a shared store, e.g. Upstash Redis
// (INCR then EXPIRE NX) or a database row per key.

export const DEFAULT_LIMITS = Object.freeze({
  perIpPerDay: 5,
  perEmailPerDay: 2, // so a stranger cannot fill someone's inbox with confirm mails
  perDay: 50, // half of Resend's free 100 mails a day, leaving room for the site's other mail
});

const DAY = 86_400;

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
 * Every counter is bumped even when one is over, so a flood stays counted.
 * @param {{ ip: string, emailKey: string }} who
 * @param {{ store: { incr(key: string, ttl: number): Promise<number> }, limits?: object, now?: number }} opts
 */
export async function spend({ ip, emailKey }, { store, limits = DEFAULT_LIMITS, now = Date.now() }) {
  const day = new Date(now).toISOString().slice(0, 10);
  const checks = [
    ['perIpPerDay', `newsletter:ip:${ip}:${day}`],
    ['perEmailPerDay', `newsletter:email:${emailKey}:${day}`],
    ['perDay', `newsletter:day:${day}`],
  ];
  const counts = await Promise.all(checks.map(([, k]) => store.incr(k, DAY)));
  const over = checks.findIndex(([name], i) => counts[i] > limits[name]);
  return over === -1 ? null : checks[over][0];
}
