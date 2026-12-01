# @cubicecho/better-auth-oidc-pairing

Pair a [better-auth](https://better-auth.com) app with OpenID Connect providers by pasting one setup URL,
instead of copying a client id, a secret and a redirect URI into its environment.

```
https://id.example.com/oidc#setup=<initial access token>&name=heautou
```

The app reads the issuer's discovery document, registers itself at its registration endpoint (RFC 7591)
and keeps the client as a [`@better-auth/sso`](https://www.npmjs.com/package/@better-auth/sso) provider,
so sign-in works at once, with no restart. Unpairing deletes the client at the provider (RFC 7592).

- Several providers side by side: one set in the app's environment, kept fixed, and any number paired
  from setup URLs (five by default).
- Providers on a LAN work. better-auth trusts only public hosts by default, and the plugin trusts each
  provider's origins for as long as it is paired.
- A sign-in can end in a one-time token the app spends over its own API, so the session never rides in
  a URL or becomes a cookie.

Peer dependencies: `better-auth` and `@better-auth/sso` `>=1.7.28 <1.8.0`, the range this package is tested
against. Node 22 or later. ESM only.

## Setup

```ts
import { oidcPairingPlugins } from '@cubicecho/better-auth-oidc-pairing';
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';

export const auth = betterAuth({
  baseURL: 'https://app.example.com',
  database,
  plugins: [
    bearer(),
    ...oidcPairingPlugins({
      clientName: 'my-app',
      // Who may pair, unpair and see issuer URLs: the owner, an admin, anyone while there are no accounts.
      canPair: async ({ userId }) => (userId === null ? (await countUsers()) === 0 : isAdmin(userId)),
      // A provider the operator set in the environment, or null. The library never reads process.env.
      pinned: process.env.OIDC_ISSUER
        ? {
            issuer: process.env.OIDC_ISSUER,
            clientId: process.env.OIDC_CLIENT_ID ?? '',
            clientSecret: process.env.OIDC_CLIENT_SECRET ?? '',
            clientAuth: 'client_secret_basic',
            name: process.env.OIDC_NAME ?? 'SSO',
          }
        : null,
      // The page that spends the one-time token, and the login page, which reads ?error=.
      signedInURL: 'https://app.example.com/auth/sso',
      errorURL: 'https://app.example.com/login',
    }),
  ],
});
```

`oidcPairingPlugins` returns `sso()` set up for pairing (its own `/sso/register` closed with
`providersLimit: 0`, `trustEmailVerified: true`), then the pairing plugin. Its second argument takes any other
`sso()` options. The plugin also defaults `account.accountLinking.requireLocalEmailVerified` to `false`, so a
provider's word on an address signs in to the account that has it; set it yourself to override.

### Database

The providers are rows of `@better-auth/sso`'s `ssoProvider` table, with four columns this plugin adds:
`name`, `source` (`env` or `paired`), `registrationAccessToken` and `registrationClientUri`. Generate the
schema with better-auth's CLI as for any plugin.

**`ssoProvider` holds client secrets and registration tokens.** Keep it out of any API you generate from
your schema.

### Routes

Two routes are browser redirects and stay HTTP. Forward them to `auth.handler`:

| Route | What it is |
|---|---|
| `GET /api/auth/oidc-pairing/sign-in/:providerId` | Where a login button links to. Sends the browser to the provider |
| `GET /api/auth/sso/callback/:providerId` | Where the provider sends the browser back. The redirect URI each pairing registers |

The environment's provider's redirect URI is `<baseURL>/sso/callback/oidc`, which the operator registers
at their provider by hand. An app moving over from `genericOAuth` can't keep the old
`/api/auth/callback/oidc` with an alias route: sso sends the new URI as `redirect_uri`, and a provider
refuses any URI it doesn't have registered. Tell operators to register the new one.

### More options

| Option | What it does |
|---|---|
| `clientMetadata` | More RFC 7591 client metadata to register with each provider, such as `client_uri`. An object, or a function given `{ baseURL }`. The fields sign-in depends on stay the plugin's |
| `afterPair(event)` | Runs once a provider is paired and stored, with `{ providerId, name, setup, provider, client, baseURL }`. `setup.token` is the setup token, for registering more clients with it (never store or log it), and `provider.document` the whole discovery document. If it throws, the pairing is undone: the row deleted and the client deleted at the provider |
| `afterUnpair(event)` | Runs once a provider is unpaired, with `{ providerId, issuer, deletedAtProvider }`, for what `afterPair` kept. What it throws is logged, not passed on |

### Starting up

Building an instance reads nothing from the database. The plugin writes the environment's provider and
trusts the stored ones at the first request (any of its endpoints, or the first `auth.handler` request),
so an instance built only to describe the endpoints (a GraphQL schema at codegen) needs no database. To
find a bad database or a clashing `oidc` row at boot rather than at the first sign-in, call
`await auth.api.listOidcProviders({})` once at startup.

`pinned: null` means "no environment provider" and removes one written before. Leave `pinned` out
entirely on an instance that shouldn't touch the environment's row, such as one only describing the
endpoints: it would otherwise delete the real instance's row and its users' account links.

### Endpoints

| `auth.api` | Route | Who | Answers |
|---|---|---|---|
| `listOidcProviders` | `GET /oidc-pairing/providers` | anyone | `{ canPair, providers: [{ providerId, name, source, issuer }] }`. `issuer` is null unless `canPair` |
| `pairOidcProvider` | `POST /oidc-pairing/pair` `{ setupUrl }` | `canPair` | The new provider |
| `unpairOidcProvider` | `POST /oidc-pairing/unpair` `{ providerId }` | `canPair` | `{ providerId, deletedAtProvider }`. It is forgotten, with its account links, even when the provider can't be reached |
| `verifyOidcSignIn` | `POST /oidc-pairing/verify` `{ token }` | anyone with a token | `{ token, userId }`: the bearer session |

Each has a documented response, so [`@cubicecho/graphql-better-auth`](https://github.com/cubicecho/graphql-better-auth)
serves them as typed GraphQL fields:

```ts
betterAuthGraphQL(auth, {
  headers: (ctx) => ctx.headers,
  include: ['listOidcProviders', 'pairOidcProvider', 'unpairOidcProvider', 'verifyOidcSignIn', /* … */],
  // Throttle verifyOidcSignIn and pairOidcProvider in `before`: better-auth's rate limiter never runs
  // for auth.api calls.
});
```

Leave `@better-auth/sso`'s own endpoints (`registerSSOProvider`, `getSSOProvider` and the rest) out of the
`include` list. They can't reach the rows this plugin writes, which have no owner, but they have nothing to
offer either.

### The sign-in

1. The login page lists `listOidcProviders` and renders a plain link per provider to
   `/api/auth/oidc-pairing/sign-in/<providerId>`: a full-page navigation, not a fetch.
2. After the provider, the browser lands on `signedInURL?token=…`.
3. That page calls `verifyOidcSignIn` **once** (the token is single-use, and React's strict mode runs
   effects twice), stores the bearer token and moves on. A failed sign-in lands on `errorURL?error=<code>`.

Pass `handOff: 'cookie'` to keep better-auth's session cookie and plain redirect instead.

### Refusals

Every refusal is a better-auth `APIError` whose `body.code` says why (graphql-better-auth's
`extensions.authCode`):

| Code | Status | When |
|---|---|---|
| `NOT_ALLOWED_TO_PAIR` | 403 | `canPair` said no |
| `ALREADY_PAIRED` | 409 | The issuer is already a provider here, pinned or paired |
| `TOO_MANY_PROVIDERS` | 400 | `maxPairedProviders` are paired |
| `NO_SUCH_PROVIDER` | 404 | Unpairing an id this plugin doesn't keep |
| `SET_BY_ENVIRONMENT` | 403 | Unpairing the environment's provider |
| `INVALID_SIGN_IN` | 400 | A one-time token that is unknown, spent or expired |
| `BAD_URL`, `NOT_A_PROVIDER`, `NO_REGISTRATION`, `EXPIRED`, `REFUSED` | 400 | The setup URL or the provider (`PairingFailure`) |
| `RATE_LIMITED` | 429 | The provider is turning requests away |

Messages are sentences to show the operator, and none contains the setup token.

## What to know

- **Every provider can sign in as any address it vouches for**, because accounts link by address. Adding
  one widens who can sign in to existing accounts, which is why pairing is `canPair`'s alone. Say so on the
  page where providers are added.
- **Account links go with their provider.** better-auth knows a user by the provider's id and the subject, not
  the issuer, so the links under an id are deleted when its provider is unpaired, when the environment's
  provider moves to another issuer, and by `pinned: null`. The users stay, and are linked again by verified
  address at their next sign-in. A new pairing never takes an id that still has links.
- **Only `true` from `canPair` is a yes.**
- **The setup token** is sent once, only to the registration endpoint named by a discovery document that
  names the pasted issuer, and is never stored or logged.
- **Trusted origins live in the process.** Run one server process per database.
- **The environment's provider** is written at every boot under the id `oidc` with no network call, and
  discovered at its first sign-in. Its endpoints must be on its issuer's origin or a public host.
- **Names**: a new account takes the provider's `name` claim, else its `preferred_username`, else the
  address's local part. sso reads only `name`, so the plugin fills the rest in from sso's `provisionUser`
  just after the account is made (an app's own `provisionUser` runs after). An app's own
  `user.create.before` hook that fills in a blank name would get there first: leave a blank name alone
  there for an SSO sign-in.
- **A client secret is required.** `@better-auth/sso` has no public-client (`none`) token auth, so the
  environment's provider needs a secret, and a pairing whose provider registers no secret is refused.
- **The id token** is verified whenever the provider sends one. sso also accepts a token response with no
  id token and reads the user from the userinfo endpoint, over the back channel, with the client's
  credentials; there is no option to refuse that.

## Moving an existing app over

For an app that kept a pairing in its own table and signed in with `genericOAuth`:

1. Copy the paired row into `ssoProvider` (`source: 'paired'`, a slug id from `providerIdFor`), with its
   endpoints from `discover(issuer)`.
2. Move the client to its new redirect URI with `updateClientRedirect(client, '<baseURL>/sso/callback/<id>')`,
   and store what it returns: the provider may rotate the secret or the registration token. If it throws, the
   instance pairs again.
3. Pass the environment's provider as `pinned`. An instance with both keeps both.

## The protocol on its own

The registration functions take and return plain data, for an app that doesn't use the plugin:

```ts
import { deleteClient, parseSetupUrl, registerClient } from '@cubicecho/better-auth-oidc-pairing';

const setup = parseSetupUrl(pasted);
const { client, provider } = await registerClient(setup, {
  clientName: 'my-app',
  redirectUri: 'https://app.example.com/api/auth/sso/callback/heautou',
});
// Store `client`: it holds the client secret and the registration access token.

const outcome = await deleteClient(client); // REMOVED, ALREADY_GONE, NOT_MANAGED, REFUSED or UNREACHABLE
```

## License

MIT
