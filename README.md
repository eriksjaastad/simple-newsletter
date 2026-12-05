# site-newsletter

Newsletter sign-up for a site: a form helper, double opt-in, one-click unsubscribe and a
command that sends a newsletter, behind a swappable mail sender (Resend now). Zero
runtime dependencies; runs in Node 18.17+ and web-standard runtimes.

## Install

```
npm install ../site-newsletter
```

## Development

```
npm test
```

Tests use `node:test` and never touch the network: `fetch` and the sender are injected.

## License

MIT
