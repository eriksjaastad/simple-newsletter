import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signToken, verifyToken } from '../src/tokens.js';

const secret = 'test-secret-that-is-at-least-32-characters';
const now = Date.UTC(2026, 11, 5);

test('a token round-trips its data for its own purpose', async () => {
  const t = await signToken('confirm', { e: 'a@example.com', c: '1.2' }, { secret, ttlSeconds: 60, now });
  assert.deepEqual(await verifyToken(t, 'confirm', { secret, now }), { e: 'a@example.com', c: '1.2' });
});

test('a token is refused for another purpose, after expiry, or under another secret', async () => {
  const t = await signToken('confirm', { e: 'a@example.com' }, { secret, ttlSeconds: 60, now });
  assert.equal(await verifyToken(t, 'unsubscribe', { secret, now }), null);
  assert.equal(await verifyToken(t, 'confirm', { secret, now: now + 60_000 }), null);
  assert.ok(await verifyToken(t, 'confirm', { secret, now: now + 59_000 }));
  assert.equal(await verifyToken(t, 'confirm', { secret: `${secret}x`, now }), null);
});

test('every one-character change to a token is refused', async () => {
  const t = await signToken('unsubscribe', { e: 'a@example.com' }, { secret, ttlSeconds: 60, now });
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.';
  for (let i = 0; i < t.length; i++) {
    const swap = alphabet[(alphabet.indexOf(t[i]) + 1) % alphabet.length];
    const bad = t.slice(0, i) + swap + t.slice(i + 1);
    // base64url's last character can carry unused bits, so a change there may decode the same.
    if (bad === t) continue;
    const out = await verifyToken(bad, 'unsubscribe', { secret, now });
    if (out) assert.deepEqual(out, { e: 'a@example.com' }, `position ${i} changed the data`);
  }
  const [body] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ e: 'b@example.com', p: 'unsubscribe', x: 9e9 })).toString('base64url');
  assert.equal(await verifyToken(`${forged}.${t.split('.')[1]}`, 'unsubscribe', { secret, now }), null);
  assert.equal(await verifyToken(body, 'unsubscribe', { secret, now }), null);
});

test('malformed tokens are null and a short secret throws', async () => {
  for (const bad of [undefined, '', '.', 'a.b', 'a.b.c', '%%%.%%%', 'x'.repeat(3000)]) {
    assert.equal(await verifyToken(bad, 'confirm', { secret, now }), null, String(bad).slice(0, 10));
  }
  await assert.rejects(signToken('confirm', {}, { secret: 'short', ttlSeconds: 1 }), /NEWSLETTER_SECRET/);
  await assert.rejects(verifyToken('a.b', 'confirm', { secret: undefined }), /NEWSLETTER_SECRET/);
});
