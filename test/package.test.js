import { test } from 'node:test';
import assert from 'node:assert/strict';

// Sites import the package by its scoped name; resolve it the same way (package self-reference),
// so this fails if package.json's name or exports drift from what the README tells people to import.
test('both documented entry points load by the scoped package name', async () => {
  const browser = await import('@eriksjaastad/simple-newsletter');
  const server = await import('@eriksjaastad/simple-newsletter/server');
  assert.equal(typeof browser.signupForm, 'function');
  assert.equal(typeof server.newsletterFromEnv, 'function');
  assert.equal(typeof server.newsletter, 'function');
});
