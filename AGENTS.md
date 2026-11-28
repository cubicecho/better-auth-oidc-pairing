# AGENTS.md — better-auth-oidc-pairing

## Project

`@cubicecho/better-auth-oidc-pairing` lets a better-auth app pair with an OIDC provider from a setup URL
(`<issuer>#setup=<token>&name=<name>`): it registers the app by Dynamic Client Registration (RFC 7591),
deletes it again on unpair (RFC 7592), and (from step 2 of the plan) keeps the provider in
`@better-auth/sso`'s table, so a pairing takes effect without rebuilding the auth instance.

It replaces the copies of `sso/pairing.ts`, `sso/settings.ts`, `sso/resolvers.ts`, `auth/auth-host.ts` and
`http/sso.ts` in seven cubicecho apps. **Read [`.agents/plan.md`](.agents/plan.md) before adding anything**:
it has the decisions (D1–D7), the target surface and the build order. Steps 0 (the protocol) and 1 (the spike: D1 holds) are done.
Step 2 (the plugin: pair, unpair, status) is next.

## Layout

- `src/setup-url.ts`: `parseSetupUrl`.
- `src/registration.ts`: `discover`, `registerClient`, `deleteClient`. Plain functions, no better-auth (D6).
- `src/errors.ts`: `PairingFailure`, `PairingError`.
- `src/defaults.ts`: `PAIRING_DEFAULTS`. `src/consts.ts`: protocol facts.
- `src/test-support/`: the fakes tests run against, a DCR provider and an OIDC provider. Not published.
- `src/sso-spike.test.ts`: what this package relies on in better-auth and `@better-auth/sso` (plan, D1). A failure there after an upgrade means the design needs another look, not a test fix.

## Rules

- **The setup token is a credential.** It's sent once, to the registration endpoint named by the issuer's
  own discovery document, after checking that the document names the pasted issuer. It never appears in an
  error, a return value or a log. Tests check both.
- **Unpair never gets stuck.** `deleteClient` never throws. It returns a `DeleteOutcome`, and the caller
  forgets the pairing whatever it says.
- **No logging and no `process.env`** (D5, D7). The app logs with its own prefix and passes its config in.
- **Failures are `PairingError`s with a `reason`**, and the message is a sentence the operator can act on.
- No `vi.mock` and no real provider: tests run against the fake on a loopback port.

## Stack

TypeScript (strict, ESM, erasable syntax only, `.ts` specifiers rewritten to `.js` on build), Vitest, Biome
with `no-negation.grit`. The cubicecho skills apply: `cubicecho_typescript`, `coding-standards`, and
`cubicecho_backend` → `sso.md` for the design this replaces.

## Scripts

```bash
npm run check   # biome (with fixes), then tsc --noEmit
npm test        # vitest
npm run build   # tsc -> dist/
```

`npm run check && npm test` is the gate.

## Releases

semantic-release on `main`, from Conventional Commits, published to npm by trusted publishing. Not released
yet. The package moves to its own repo (`cubicecho/better-auth-oidc-pairing`) before the first release.
