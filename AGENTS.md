# AGENTS.md

`@cubicecho/better-auth-oidc-pairing` lets a better-auth app pair with an OIDC provider from a setup URL
(`<issuer>#setup=<token>&name=<name>`): it registers the app by Dynamic Client Registration (RFC 7591),
deletes it again on unpair (RFC 7592), and keeps the provider in `@better-auth/sso`'s table, so a pairing
takes effect without rebuilding the auth instance.

It replaces the copies of `sso/pairing.ts`, `sso/settings.ts`, `sso/resolvers.ts`, `auth/auth-host.ts` and
`http/sso.ts` in seven cubicecho apps. **Read [`_agents/plan.md`](_agents/plan.md) before adding anything**:
it has the decisions, the target surface, the build order and what is left.

## Commands

```bash
npm ci
npm run check       # biome with fixes (CI runs `biome ci`, which writes none), then tsc --noEmit
npm test            # vitest, one pass; npm run test:watch keeps it running
npm run build       # tsc -> dist/
npm run llms        # writes llms.txt from _agents/docs/ and the exports; gitignored
npm run docs:check  # pages, links and what ships; run llms first
```

`npm run check && npm test` is the gate. `prepack` runs `build` and `llms`, so the published `llms.txt`
always matches.

## Stack

TypeScript (strict, ESM, erasable syntax only, `.ts` specifiers rewritten to `.js` on build), Vitest, Biome
with `no-negation.grit`. The cubicecho skills apply: `cubicecho_typescript`, `coding-standards`,
`agent-docs-standards`, and `cubicecho_backend` → `sso.md` for the design this replaces.

## Layout

- `src/setup-url.ts`: taking a setup URL apart.
- `src/registration.ts`: the protocol. Plain functions, no better-auth (D6).
- `src/plugin.ts`: the plugin, its endpoints and hooks, and the preset that installs it after `sso()`.
- `src/names.ts`: a new account's name from `name`, `preferred_username` or the address.
- `src/hand-off.ts`: the one-time token a sign-in ends in, and taking the session cookie off the callback.
- `src/openapi.ts`: the endpoints' documented responses, which graphql-better-auth types its fields from.
- `src/providers.ts`: the provider rows in `ssoProvider`, the columns the plugin adds to it, and the
  environment's provider.
- `src/trust.ts`: trusting the providers' origins in both of better-auth's lists (plan, D1 and D10).
- `src/provider-id.ts`: a pairing's id.
- `src/errors.ts`, `src/defaults.ts`, `src/consts.ts`: failures, settings, protocol facts.
- `src/test-support/`: the fakes tests run against, a DCR provider and an OIDC provider. Not published.
- `src/sso-spike.test.ts`: what this package relies on in better-auth and `@better-auth/sso` (plan, D1). A
  failure there after an upgrade means the design needs another look, not a test fix.
- `_agents/docs/`: pages for agents using the package. They ship with it; the rest of `_agents/` doesn't.

## Rules

- **The setup token is a credential.** It's sent once, to the registration endpoint named by the issuer's
  own discovery document, after checking that the document names the pasted issuer. It never appears in an
  error, a return value or a log. Tests check both.
- **Unpair never gets stuck.** `deleteClient` never throws. It returns a `DeleteOutcome`, and the caller
  forgets the pairing whatever it says.
- **No logging and no `process.env`** (D5, D7). The app logs with its own prefix and passes its config in.
- **Failures are `PairingError`s with a `reason`**, and the message is a sentence the operator can act on.
- **Trust follows the rows.** Anything that adds or removes a provider row calls `retrust` afterwards, and
  `createOriginTrust` gets the context from `init`, never a request's copy (the handler's copy rebuilds its
  own list per request). The trust lives in the process, so one server process per database.
- **A provider's account links go when it does**, or when its issuer changes, and a pairing never takes an id
  that has links: better-auth finds a user by provider id and subject, so a leftover link signs in whoever the
  next provider gives that subject. Passwords (`credential`) are never deleted.
- **A row without a `source` is not ours.** The endpoints answer NOT_FOUND for it, and the environment's id
  held by one refuses the first request.
- **Building an instance touches no database.** `init` only sets up the trust; the first read (`ready` in
  `plugin.ts`) runs at the first request, from every endpoint and from the `trustedOrigins` function. A new
  endpoint awaits `ready` first. `pinned` left out never touches the environment's row; `null` removes it.
- **Names are filled in from sso's `provisionUser`** (`names.ts`), because better-auth drops claims the user
  schema has no column for before the create hooks run. Every row carries `CLAIM_MAPPING`.
- **`afterPair` failing undoes the pairing** as a failed row write does: row, trust, client at the provider.
- **Every endpoint a client calls has its response documented** in `openapi.ts`, or graphql-better-auth
  serves it as `JSON`. `graphql.test.ts` fails when one is untyped. A browser redirect takes a path
  parameter, which keeps it out of GraphQL.
- **Refusals are `APIError`s with a `code`** from `OidcPairingErrorCode` or `PairingFailure`, which
  graphql-better-auth passes on as `extensions.authCode`.
- No `vi.mock` and no real provider: tests run against the fakes on loopback ports.

## Always

- Run `npm run check && npm test` before a commit, and `npm run build`, `npm run llms` and
  `npm run docs:check` after a docs or export change.
- Update `_agents/docs/` with an API change: an option, an endpoint, an error code, a default. The README
  keeps the pitch, the install and one quick start, with absolute links.
- Make the first sentence of an export's doc comment stand alone: `agent-docs llms` takes it as the index
  entry.

## Ask first

- A new dependency, or a public API change.
- Widening the peer range (plan, D8).

## Never

- Put the setup token in an error, a return value or a log, or log anything from the library.
- Hand-edit or commit `llms.txt`, write the version in prose, or edit the version or `CHANGELOG.md`;
  releases write those.

## Releases

semantic-release on `main`, from Conventional Commits, published to npm by trusted publishing.
