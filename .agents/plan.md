# Plan: `@cubicecho/better-auth-oidc-pairing`

Tracking issue: cubicecho/graphql-better-auth#5.

## Goal

Seven apps (engrafo, ephemeris, ethos, philotes, ravocal, telos, s3-artifacts-mcp) let the operator pair
an OIDC provider by pasting a setup URL (`<issuer>#setup=<token>&name=<name>`), and each has its own
copy of the code: `sso/pairing.ts`, `sso/settings.ts`, `sso/resolvers.ts`, `auth/auth-host.ts`,
`http/sso.ts`. This package replaces those files with a better-auth plugin, so that:

- pairing, unpairing and status are better-auth endpoints, which `@cubicecho/graphql-better-auth`
  serves as GraphQL with no code in the app;
- a pairing takes effect without rebuilding the auth instance (no `AuthHost`);
- the security rules (the discovery issuer check, a setup token that is never stored, an unpair that
  forgets the row even when the provider can't be reached) live in one place, with one test suite.

## What `@better-auth/sso` gives us (read from 1.7.28's source)

| Need | `@better-auth/sso` | Notes |
|---|---|---|
| Provider stored in the database, read per sign-in | Yes: `ssoProvider` table, looked up by `providerId` | No rebuild needed. This is the main reason to build on it |
| Sign-in flow (state, PKCE, nonce, id token check) | Yes: `signInSSO`, `/sso/callback/:providerId` | Kept upstream |
| Registering a client from a setup URL (RFC 7591) | **No** | This package |
| Deleting it at the provider (RFC 7592) | **No** | This package |
| Registering before anyone has signed in | **No**: `/sso/register` has `sessionMiddleware`, and the row takes `userId` from the session | This package writes the row through the adapter itself (`userId` is optional in the schema) |
| Stopping clients from registering their own providers | `providersLimit: 0` turns `/sso/register` off | The preset sets it, so the only way in is a pairing |
| A LAN issuer (heautou at 192.168.x.x) | Only if its origin is in `trustedOrigins`; otherwise `discovery_private_host` / `discovery_untrusted_origin`, at sign-in too (`assertOIDCEndpointAllowed`) | **Risk, see D1.** With a static `baseURL`, better-auth reads `trustedOrigins` once at creation |
| Trusting the provider's `email_verified` and linking by address | Only with `trustEmailVerified` (deprecated). **`accountLinking.trustedProviders` is ignored**: the plugin passes `trustProviderByName: false` (spike) | The preset sets `trustEmailVerified: true`. Its warning's condition ("users cannot freely register providers") holds, because `providersLimit: 0` makes a pairing the only way in. Watch for its removal upstream. With it off, new users get `emailVerified: false` and an existing account refuses to link (`account not linked`) |
| `domain` (required column) | Used to match an email to a provider, and for `domainVerified` trust | Write the issuer's host. Sign-in goes by `providerId` and never by email |
| Client secret storage | Plain JSON in `ssoProvider.oidcConfig` | The same as `oidc_settings` today. Apps keep the table out of their GraphQL schema |
| Where the sign-in ends | `setSessionCookie`, then a redirect to `callbackURL` | Our apps end in a one-time token: an `after` hook on the callback does that (D3) |
| Dependency weight | Pulls in `samlify`, `@xmldom/xmldom`, `fast-xml-parser` (~2.5 MB) for SAML we don't use | Acceptable; noted |

## Decisions

**D1. Build on `@better-auth/sso`. Decided by the spike (`src/sso-spike.test.ts`, 2026-11-27, better-auth
and `@better-auth/sso` 1.7.28).** A provider row written through the adapter, with no session and no
`userId`, signs a loopback (private-host) issuer in with no rebuild, as long as the plugin trusts the
origin in **two** places:

- **its `init` contributes a `trustedOrigins` function.** `auth.handler` rebuilds the trusted origins from
  the options on every request (`auth/base.mjs`), so this covers the callback.
- **it adds the origin to the live `ctx.trustedOrigins` list** at boot (from the row) and on pair, and
  removes it on unpair. `auth.api` calls (the sign-in start) check against the list built at creation,
  and better-auth builds that list *before* plugins' `init` runs, so a plugin's function never reaches it,
  not even at boot.

Either half alone fails: the live list alone fails the callback (`discovery_failed`), and the function
alone fails the start (`not publicly routable`). With a dynamic `baseURL` the function alone is enough.
The live-list half relies on better-auth internals. The spike's tests stay in the suite as regression
tests, and CI runs them against the lowest and latest of the peer range.

The fallback (packaging `genericOAuth` + `AuthHost`) is not needed.

**D2. Several providers per instance, each a row keyed by its `providerId`.** The environment's provider
(D5) and any number of paired ones sit side by side, up to `PAIRING_DEFAULTS.maxPairedProviders`.

- **Ids:** the environment's provider is `PAIRING_DEFAULTS.pinnedProviderId` (`oidc`). A pairing's id is a
  slug of the setup URL's `name` (`heautou`), with `-2`, `-3`… when it is taken. The id is the last part
  of the callback path, and each pairing registers its own exact redirect URI.
- **An issuer is paired once.** Pairing an issuer that is already a provider (pinned or paired) is
  `CONFLICT`.
- **Every provider can vouch for any address**, because linking by address is on (`trustEmailVerified`).
  So each one added widens who can sign in as an existing account. Only a caller passing `canPair` adds one,
  and the apps' settings page says this where a provider is added.
- **Extra columns on `ssoProvider`** (through the sso plugin's `schema.ssoProvider.additionalFields`, set by
  the preset): `name` (the button's label), `source` (`env` or `paired`), `registrationAccessToken` and
  `registrationClientUri` (RFC 7592). One row per provider, nothing to keep in step with it. A row
  without a `source` is not ours: the plugin's endpoints answer NOT_FOUND for it.

**D3. The plugin ends the sign-in, not the app.** An `after` hook on `/sso/callback/:providerId`
replaces the session cookie with a one-time token on the redirect (`/auth/sso?token=…`), as
`http/sso.ts` does now. A GET start endpoint calls `signInSSO` and redirects, so the browser gets the
state cookie. Apps forward `/api/auth/*` to `auth.handler` for these two routes, and `http/sso.ts`
goes away. Option `handOff: 'one-time-token' | 'cookie'`, default the first.

**D4. Who may pair is the app's rule**, passed in as `canPair({ userId })`. The apps differ: owner in
s3-artifacts-mcp, admin in ethos, anyone while there are no users in all of them. The same rule covers
unpairing and seeing issuers. Refusals are `FORBIDDEN`.

**D5. The environment's provider is passed in, not read, and is fixed.** Option
`pinned?: { issuer, clientId, clientSecret, clientAuth, name } | null`; the app reads `OIDC_ISSUER` and
friends itself, and the library never reads `process.env`. At boot (the plugin's `init`) the pinned
provider is written as the row `oidc` with `source: env`, or updated when it changed, and an `env` row is
deleted when `pinned` is gone. It makes no network call at boot: the row has no endpoints, and the sso
plugin discovers them at the first sign-in. Pairing still works beside it (D2). Unpairing it is
`FORBIDDEN` ("set by the environment"), and status lists it with `source: env`. A paired row is never
touched by this.

**D6. The protocol half is plain functions, not tied to better-auth.** `parseSetupUrl`, `discover`,
`registerClient` and `deleteClient` take and return plain data, and are exported, so a fallback (D1)
or a non-better-auth app can use them.

**D7. No logging.** Functions return outcomes (`DeleteOutcome`) and throw `PairingError`s. The app
logs with its own prefix. The setup token never appears in an error message.

**D8. The peer range is the one tested: `better-auth` and `@better-auth/sso` `>=1.7.28 <1.8.0`.** 1.7.28 is
the version the spike proved. A minor release can move the internals D1 relies on, so 1.8 is let in
only by a release of this package whose CI has run against it. CI runs the lowest and the latest of the
range. An app on an older better-auth upgrades as part of moving over (step 5).

**D9. Existing instances move over without losing a provider.**

- **A pairing** moves to its new callback (`/api/auth/sso/callback/<id>`, was `/api/auth/callback/oidc`)
  by an RFC 7592 update of its `redirect_uris` (`updateClientRedirect`), and takes a slug id as a new
  pairing would. A provider that refuses leaves that instance to pair again, and the migration says so in
  the log.
- **The environment's provider** keeps the id `oidc`. Its redirect URI was registered by hand, and there is
  no registration token to update it with. An alias of the old path can't help (sso sends the new URI as
  `redirect_uri`, and the provider refuses any it doesn't know), so each app's move is a breaking change:
  operators register `/api/auth/sso/callback/oidc` at their provider, and the app logs it at boot.
- **A client secret is required** for the environment's provider: sso has no public-client token auth.
  Each app's preflight refuses `OIDC_ISSUER` without `OIDC_CLIENT_SECRET`, in the same breaking change.
- **An instance with both** keeps both: the pairing, dormant today because the environment won, comes back
  as a second provider.

**D10. Trusting a provider's origins.** The plugin trusts the origin of the issuer and of every endpoint
it fetches (token, JWKS, userinfo), in both places (D1), and stops trusting one when no remaining provider
uses it. Trusted origins are also valid `callbackURL` targets in better-auth, so a paired provider's
origin becomes one; it is a provider the owner chose to trust, so that is accepted.

## Public surface (target)

```ts
// The protocol (steps 0, 2)
parseSetupUrl(text, fallbackName?): SetupUrl
discover(issuer, overrides?): Promise<ProviderMetadata>
registerClient(setup, client, overrides?): Promise<{ client: RegisteredClient; provider: ProviderMetadata }>
deleteClient(registration, overrides?): Promise<DeleteOutcome>
updateClientRedirect(registration, redirectUri, overrides?): Promise<RegisteredClient>
PairingError, PairingFailure, ClientAuthMethod, DeleteOutcome, PAIRING_DEFAULTS

// The plugin (steps 2–3)
oidcPairingPlugins(options): [ReturnType<typeof sso>, ReturnType<typeof oidcPairing>]
//   sso() preset: providersLimit 0, trustEmailVerified, the extra ssoProvider columns (D2)
//   oidcPairing(): listOidcProviders (GET), pairOidcProvider, unpairOidcProvider (POST),
//   startOidcSignIn (GET, redirect, step 3); trusted origins (D1, D10); the hand-off hook (D3, step 3)
interface OidcPairingOptions {
  clientName: string;                                    // what the app asks the provider to call it
  canPair(caller: { userId: string | null }): boolean | Promise<boolean>;  // D4
  pinned?: PinnedProvider | null;                        // D5
  signedInURL: string;                                   // step 3: where the hand-off redirects
  errorURL: string;                                      // step 3
  handOff?: 'one-time-token' | 'cookie';                 // step 3
  settings?: Partial<PairingSettings>;
}
```

## Build order

0. **Scaffold and the protocol (no better-auth).** Package, tooling, CI, release. `setup-url.ts`,
   `registration.ts`, `errors.ts`, `defaults.ts`, `consts.ts`, ported from s3-artifacts-mcp's
   `sso/pairing.ts` with its tests, against a fake DCR provider on loopback. *Done.*
1. **Spike D1. Done** (`src/sso-spike.test.ts`, with `src/test-support/fake-oidc.ts`). Results:
   (a) a loopback issuer signs in with no rebuild when trusted in both places (D1), (b) an existing
   account links only with `trustEmailVerified`, (c) `providersLimit: 0` refuses `/sso/register` even
   signed in, (d) a row with no `userId` can't be updated, deleted or listed by any signed-in user.
   Also: an untrusted issuer makes `signInSSO` *throw* an `APIError` rather than redirect, so the start
   endpoint (D3) must catch it and redirect to `errorURL` itself.
2. **Plugin: pair, unpair, status. Done.** The endpoints, `canPair`, CONFLICT and FORBIDDEN,
   several providers (D2), the pinned provider (D5), trusted origins (D1, D10), `updateClientRedirect`.
   Tests through `auth.api`, ending in a whole sign-in through a provider paired from a setup URL.
   graphql-better-auth's view of the endpoints is checked in step 4, with the README. Built as:
   `listOidcProviders` (GET `/oidc-pairing/providers`), `pairOidcProvider` (POST `/oidc-pairing/pair`) and
   `unpairOidcProvider` (POST `/oidc-pairing/unpair`); the columns come from the plugin's own `schema`,
   which better-auth merges into `ssoProvider`, so an app's own `sso()` options are untouched. The issuer
   and limit checks run before the provider is called. A pinned provider's endpoints must sit on its
   issuer's origin or a public host: it is discovered at sign-in, and only the issuer's origin is trusted
   for it.
3. **Plugin: start and hand-off. Done.** The GET start endpoint and the callback hook (D3), with the
   one-time token. Tests port s3-artifacts-mcp's `http/sso.test.ts`: the whole flow, linking, a name
   from `preferred_username`, no address, bad state. Built as: `startOidcSignIn`
   (GET `/oidc-pairing/sign-in/:providerId`, a path parameter so graphql-better-auth leaves it to HTTP), which
   calls `sso()`'s `signInSSO` in-process and redirects, or redirects to `errorURL?error=` when it throws; an
   after hook on the callback that swaps the session cookie (and the bearer plugin's `set-auth-token`) for
   `signedInURL?token=`; and `verifyOidcSignIn`, which spends the token for `{ token, userId }`. The token is
   the plugin's own (hashed, in better-auth's verification table), so apps can drop the `oneTimeToken`
   plugin. Not ported in 1.0: a name from `preferred_username`; 1.1 adds it (4b).
4. **Docs and release. Done:** 1.0.0, published by trusted publishing from the release workflow.
4b. **1.1.0, from what moving the apps turned up. Done.** `clientMetadata` (ethos and telos register
   `client_uri`), `afterPair`/`afterUnpair` (their second, device client, registered with the same setup
   token), names from `preferred_username` then the address (through sso's `provisionUser`), no database
   read until the first request and `pinned` left out leaving the environment's row alone (an instance
   that only describes the endpoints at codegen), and the README no longer claiming an alias of the old
   callback works.
5. **Migrate s3-artifacts-mcp, then the other six.** For each app: better-auth up to the peer range (D8),
   a data migration from `oidc_settings` to `ssoProvider`, and the RFC 7592 update to the new redirect URI
   (D9). This package exports `updateClientRedirect` for it, written in step 2 beside `deleteClient`. Each
   app also: requires a client secret, lists several providers (the environment's beside paired ones), and
   opens pairing with no owner only for a window after start (the app's `canPair`), the owner pairing from
   Settings after that. The env apps' moves are breaking changes (D9).

## Settled

- Package home: its own repo, `cubicecho/better-auth-oidc-pairing`, laid out as graphql-better-auth.
- `trustEmailVerified` stays on (see the table above) until better-auth removes it.
- Several providers per instance, the environment's kept fixed beside the paired ones (D2, D5), and an
  instance with both today keeps both (D9).
