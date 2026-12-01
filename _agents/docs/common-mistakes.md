# Common mistakes

Mistakes that compile and start without an error and then go wrong, each with what happens and the fix.

- [Generating the schema with userId required](#generating-the-schema-with-userid-required)
- [Passing pinned: null on an instance that only describes the endpoints](#passing-pinned-null-on-an-instance-that-only-describes-the-endpoints)
- [Letting anyone pair](#letting-anyone-pair)
- [Leaving out bearer()](#leaving-out-bearer)
- [Spending the one-time token twice](#spending-the-one-time-token-twice)
- [Fetching the sign-in route](#fetching-the-sign-in-route)
- [Running more than one server process per database](#running-more-than-one-server-process-per-database)
- [Filling in a blank name in a user.create.before hook](#filling-in-a-blank-name-in-a-usercreatebefore-hook)
- [Keeping the old callback as an alias](#keeping-the-old-callback-as-an-alias)
- [Setting redirectURI on sso()](#setting-redirecturi-on-sso)
- [Writing the environment's issuer another way](#writing-the-environments-issuer-another-way)
- [Using baseURL as client_uri](#using-baseurl-as-client_uri)
- [Relying on better-auth's rate limiter for auth.api](#relying-on-better-auths-rate-limiter-for-authapi)
- [Serving the ssoProvider table](#serving-the-ssoprovider-table)
- [Installing oidcPairing on its own](#installing-oidcpairing-on-its-own)

## Generating the schema with userId required

`sso()` declares `ssoProvider.userId` as required, and the plugin's rows have no owner. With that schema a pairing fails with a `NOT NULL` error (after registering the client, which is deleted again), and with a `pinned` provider `auth.handler` refuses every request. The memory adapter hides it, so tests pass. Add this plugin, or make the column nullable in a schema written by hand.

```ts
import type { BetterAuthPlugin } from 'better-auth';

export const ownerlessProviders = {
  id: 'ownerless-providers',
  schema: { ssoProvider: { fields: { userId: { type: 'string', required: false } } } },
} satisfies BetterAuthPlugin;
```

## Passing pinned: null on an instance that only describes the endpoints

`null` deletes the environment's row and the account links under its id at the first request, so a codegen or schema-only instance that shares the database takes away the real instance's sign-in until that restarts. Leave `pinned` out there.

```ts
import { oidcPairingPlugins } from '@cubicecho/better-auth-oidc-pairing';

export const describing = oidcPairingPlugins({
  clientName: 'my-app',
  canPair: () => false,
  signedInURL: '/auth/sso',
  errorURL: '/login',
});
```

## Letting anyone pair

A paired provider signs in to the existing account with any address it vouches for, so whoever can pair can sign in as anyone. Keep `canPair` to an owner or an admin, warn on the page where providers are added, and set `requireLocalEmailVerified` if accounts with unverified addresses must stay out of reach.

```ts
import type { BetterAuthOptions } from 'better-auth';

export const account: BetterAuthOptions['account'] = {
  accountLinking: { requireLocalEmailVerified: true },
};
```

## Leaving out bearer()

`verifyOidcSignIn` answers a session token, and without better-auth's `bearer()` plugin `Authorization: Bearer` is ignored: `getSession` answers `null` and no error is raised.

```ts
import { oidcPairingPlugins, type OidcPairingOptions } from '@cubicecho/better-auth-oidc-pairing';
import { bearer } from 'better-auth/plugins';

export const plugins = (options: OidcPairingOptions) => [bearer(), ...oidcPairingPlugins(options)];
```

## Spending the one-time token twice

React's strict mode runs effects twice, so an unguarded effect calls `verifyOidcSignIn` again. The second call answers `INVALID_SIGN_IN`, and the user sees an error after a good sign-in. Guard it with a ref, as in [the sign-in](sign-in.md).

## Fetching the sign-in route

`/api/auth/oidc-pairing/sign-in/<providerId>` sets a cookie and redirects to another origin, for a browser navigation. A `fetch` follows the redirect itself and the page never goes to the provider. Link to it.

```ts
export const signInPath = (providerId: string) => `/api/auth/oidc-pairing/sign-in/${providerId}`;
```

## Running more than one server process per database

Trust in a provider's origins is kept in the process. A LAN provider paired through one process is not trusted in another that is already running, where its sign-in ends in `?error=discovery_private_host`. Run one process per database.

## Filling in a blank name in a user.create.before hook

The plugin names an account after it is made, and only when it has no name. A hook that fills a blank name in first wins over the provider's `preferred_username`. Return the user as it is when the name is blank and the sign-in is SSO.

```ts
import type { BetterAuthOptions } from 'better-auth';

export const databaseHooks: BetterAuthOptions['databaseHooks'] = {
  user: {
    create: {
      before: async (user, ctx) => {
        const isSso = ctx?.path?.startsWith('/sso/callback') ?? false;
        return { data: isSso ? user : { ...user, name: user.name || user.email } };
      },
    },
  },
};
```

## Keeping the old callback as an alias

An app moving from `genericOAuth` can't keep `/api/auth/callback/oidc` with an alias route: sso sends `/api/auth/sso/callback/<id>` as `redirect_uri`, and the provider refuses a URI it doesn't have registered. Move a pairing with `updateClientRedirect`, and have operators register the new URI for the environment's provider ([migrating](migrating-from-genericoauth.md)).

## Setting redirectURI on sso()

With `redirectURI` in the second argument, sso sends that URI while the pairing registered `/sso/callback/<providerId>`, so the provider refuses the sign-in. Leave it out.

## Writing the environment's issuer another way

`pinned.issuer` has to be the issuer the discovery document names, character for character. One trailing slash more or less ends the sign-in in `?error=issuer_mismatch`, with nothing said at boot. Copy it from `<issuer>/.well-known/openid-configuration`.

## Using baseURL as client_uri

The `baseURL` given to `clientMetadata` and `afterPair` ends in better-auth's path, so `client_uri: baseURL` registers `https://app.example.com/api/auth`. Take its origin.

```ts
import type { OidcPairingOptions } from '@cubicecho/better-auth-oidc-pairing';

export const clientMetadata: OidcPairingOptions['clientMetadata'] = ({ baseURL }) => ({
  client_uri: new URL(baseURL).origin,
});
```

## Relying on better-auth's rate limiter for auth.api

The limiter runs in `auth.handler` and never for `auth.api` calls, which is how GraphQL resolvers call the endpoints. Throttle `pairOidcProvider` and `verifyOidcSignIn` yourself ([endpoints](endpoints.md#graphql)).

## Serving the ssoProvider table

`ssoProvider` holds client secrets (in `oidcConfig`) and registration tokens as plain text. Exclude it from any API generated from the database schema, and show providers with `listOidcProviders`.

## Installing oidcPairing on its own

`oidcPairing` beside your own `sso()` leaves out what `oidcPairingPlugins` sets on it: `/sso/register` stays open to any signed-in user, providers' `email_verified` is ignored so no account links by address, and an account with no `name` claim gets no name. Use `oidcPairingPlugins`, and pass `sso()`'s options as its second argument.

```ts
import { oidcPairingPlugins, type OidcPairingOptions } from '@cubicecho/better-auth-oidc-pairing';

export const plugins = (options: OidcPairingOptions) =>
  oidcPairingPlugins(options, { disableImplicitSignUp: true });
```
