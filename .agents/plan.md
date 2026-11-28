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

**D2. One provider per instance, under a fixed id** (`PAIRING_DEFAULTS.providerId`, `oidc`). It matches
today's apps and keeps `trustedProviders` static.

**D3. The plugin ends the sign-in, not the app.** An `after` hook on `/sso/callback/:providerId`
replaces the session cookie with a one-time token on the redirect (`/auth/sso?token=…`), as
`http/sso.ts` does now. A GET start endpoint calls `signInSSO` and redirects, so the browser gets the
state cookie. Apps forward `/api/auth/*` to `auth.handler` for these two routes, and `http/sso.ts`
goes away. Option `handOff: 'one-time-token' | 'cookie'`, default the first.

**D4. Who may pair is the app's rule**, passed in as `canPair(ctx)`. The apps differ: owner in
s3-artifacts-mcp, admin in ethos, anyone while there are no users in all of them. Refusals are
`FORBIDDEN`. Pairing over an existing pairing is `CONFLICT`.

**D5. The environment-pinned provider (`OIDC_ISSUER`, per `cubicecho_backend` → sso.md) is passed in,
not read.** Option `pinned?: { issuer, clientId, clientSecret, name }`. When it's set, pairing is
refused and the pinned provider is upserted as the row at boot. The library never reads `process.env`.

**D6. The protocol half is plain functions, not tied to better-auth.** `parseSetupUrl`, `discover`,
`registerClient` and `deleteClient` take and return plain data, and are exported, so a fallback (D1)
or a non-better-auth app can use them.

**D7. No logging.** Functions return outcomes (`DeleteOutcome`) and throw `PairingError`s. The app
logs with its own prefix. The setup token never appears in an error message.

**D8. The peer range is the one tested: `better-auth` and `@better-auth/sso` `>=1.7.28 <1.8.0`.** 1.7.28 is
the version the spike proved. A minor release can move the internals D1 relies on, so 1.8 is let in
only by a release of this package whose CI has run against it. CI runs the lowest and the latest of the
range. An app on an older better-auth upgrades as part of moving over (step 5).

**D9. Existing pairings move to the new callback by an RFC 7592 update.** The sso plugin's callback is
`/api/auth/sso/callback/<id>`, where today's is `/api/auth/callback/oidc`. An app's migration updates the
client's `redirect_uris` at the provider with the registration access token. A provider that refuses
leaves that instance to pair again, and the migration says so in the log.

## Public surface (target)

```ts
// The protocol (step 0)
parseSetupUrl(text, fallbackName?): SetupUrl
discover(issuer, overrides?): Promise<ProviderMetadata>
registerClient(setup, client, overrides?): Promise<RegisteredClient>
deleteClient(registration, overrides?): Promise<DeleteOutcome>
PairingError, PairingFailure, ClientAuthMethod, DeleteOutcome, PAIRING_DEFAULTS

// The plugin (steps 2–3)
oidcPairingPlugins(options): [ReturnType<typeof sso>, ReturnType<typeof oidcPairing>]
//   sso() preset: providersLimit 0, trustEmailVerified, the trustedOrigins function
//   oidcPairing(): endpoints getOidcPairing (GET), pairOidc, unpairOidc (POST), startOidcSignIn (GET, redirect);
//   the callback hand-off hook (D3)
interface OidcPairingOptions {
  clientName: string;                     // what the app asks the provider to call it
  canPair(ctx): Promise<boolean>;         // D4
  signedInURL: string;                    // where the hand-off redirects: `${appUrl}/auth/sso`
  errorURL: string;                       // `${appUrl}/login`
  pinned?: PinnedProvider;                // D5
  handOff?: 'one-time-token' | 'cookie';  // D3
  settings?: Partial<PairingSettings>;
}
```

## Build order

0. **Scaffold and the protocol (no better-auth).** Package, tooling, CI, release. `setup-url.ts`,
   `registration.ts`, `errors.ts`, `defaults.ts`, `consts.ts`, ported from s3-artifacts-mcp's
   `sso/pairing.ts` with its tests, against a fake DCR provider on loopback. *Started.*
1. **Spike D1. Done** (`src/sso-spike.test.ts`, with `src/test-support/fake-oidc.ts`). Results:
   (a) a loopback issuer signs in with no rebuild when trusted in both places (D1), (b) an existing
   account links only with `trustEmailVerified`, (c) `providersLimit: 0` refuses `/sso/register` even
   signed in, (d) a row with no `userId` can't be updated, deleted or listed by any signed-in user.
   Also: an untrusted issuer makes `signInSSO` *throw* an `APIError` rather than redirect, so the start
   endpoint (D3) must catch it and redirect to `errorURL` itself.
2. **Plugin: pair, unpair, status.** Endpoints, `canPair`, CONFLICT and FORBIDDEN, the pinned
   provider, the trusted-origin bookkeeping. Tests through `auth.api` and through graphql-better-auth.
3. **Plugin: start and hand-off.** The GET start endpoint and the callback hook (D3), with the
   one-time token. Tests port s3-artifacts-mcp's `http/sso.test.ts`: the whole flow, linking, a name
   from `preferred_username`, no address, bad state.
4. **Docs and release.** README (setup, the app's half: forward the routes, exclude the table, the
   login page), AGENTS.md rules, first `feat:` release to npm.
5. **Migrate s3-artifacts-mcp, then the other six.** For each app: better-auth up to the peer range (D8),
   a data migration from `oidc_settings` to `ssoProvider`, and the RFC 7592 update to the new redirect URI
   (D9). This package exports `updateClientRedirect` for it, written in step 2 beside `deleteClient`.

## Settled

- Package home: its own repo, `cubicecho/better-auth-oidc-pairing`, laid out as graphql-better-auth.
- `trustEmailVerified` stays on (see the table above) until better-auth removes it.
