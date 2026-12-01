# The environment's provider and starting up

How to pass a provider the operator set in the environment, what `pinned` does when it is a provider, `null` or left out, and what runs at the first request.

The library never reads `process.env`. Read it yourself and pass the result:

```ts
import { ClientAuthMethod, oidcPairingPlugins, type PinnedProvider } from '@cubicecho/better-auth-oidc-pairing';

function pinnedFromEnv(env: NodeJS.ProcessEnv): PinnedProvider | null {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_NAME } = env;
  if (!OIDC_ISSUER) {
    return null;
  }
  if (!OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) {
    throw new Error('OIDC_ISSUER needs OIDC_CLIENT_ID and OIDC_CLIENT_SECRET.');
  }
  return {
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
    clientAuth: ClientAuthMethod.Basic,
    name: OIDC_NAME ?? 'SSO',
  };
}

export const plugins = oidcPairingPlugins({
  clientName: 'my-app',
  canPair: () => false,
  pinned: pinnedFromEnv(process.env),
  signedInURL: '/auth/sso',
  errorURL: '/login',
});
```

- It is kept under the id `oidc` (`settings.pinnedProviderId`), so the operator registers `<baseURL>/sso/callback/oidc` at the provider by hand, such as `https://app.example.com/api/auth/sso/callback/oidc`.
- A client secret is required. `@better-auth/sso` sends one as `client_secret_basic` or `client_secret_post` and has no public-client (`none`) method.
- `issuer` is the one the discovery document names, character for character, a trailing slash included. Otherwise the sign-in ends in `?error=issuer_mismatch`.
- It is written without a network call and discovered at its first sign-in. Its endpoints have to be on the issuer's origin or on a public host, because only the issuer's origin is trusted for it.
- It can't be unpaired (`SET_BY_ENVIRONMENT`), and its issuer can't be paired beside it (`ALREADY_PAIRED`). It doesn't count against `maxPairedProviders`.

## What `pinned` means

| `pinned` | At the first request |
|---|---|
| A provider | The `oidc` row is written, or rewritten to match. Another issuer also deletes the account links under `oidc` |
| `null` | An `oidc` row written before is deleted, with the account links under `oidc` |
| Left out | The `oidc` row is not touched |

Leave it out on an instance that only describes the endpoints and shares a database with the real one, such as one built for GraphQL codegen. Paired rows are never touched by any of the three.

Users whose links were deleted stay, and are linked again by verified address at their next sign-in. Links already under `oidc` when its row is first written stay too: an app [moving over](migrating-from-genericoauth.md) brings them. If they belong to another provider, delete those `account` rows first.

## When things run

`betterAuth(…)` reads nothing from the database, so an instance built only to describe the endpoints needs none. The first request (a call to one of the plugin's endpoints other than `verifyOidcSignIn`, or any request through `auth.handler`) syncs the environment's provider and trusts the stored providers' origins. If that fails, the request is refused and the next one tries again.

With `pinned` set or `null`, a row with the id `oidc` that this plugin did not write makes that step throw, so `auth.handler` refuses every request until the row has another id. Call `listOidcProviders` [at boot](01-install.md#at-boot) to find that early.

## Trusted origins

better-auth trusts only public hosts by default. The plugin trusts the origins of each provider's issuer and of the endpoints stored for it (token, JWKS, userinfo) while the provider exists, so a provider on a LAN works with nothing in `trustedOrigins`. Origins the app trusts itself are left alone. A trusted origin is also a valid `callbackURL` target in better-auth.

The trust is kept in the process, so run one server process per database.
