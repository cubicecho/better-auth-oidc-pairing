# Endpoints and GraphQL

The plugin's endpoints on `auth.api` and over HTTP, who may call each, and how to serve them as GraphQL fields with @cubicecho/graphql-better-auth.

Routes are under better-auth's base path (`/api/auth`).

| `auth.api` | Route | Who | Answers |
|---|---|---|---|
| `listOidcProviders` | `GET /oidc-pairing/providers` | anyone | `{ canPair, providers: [{ providerId, name, source, issuer }] }` |
| `pairOidcProvider` | `POST /oidc-pairing/pair` `{ setupUrl }` | `canPair` | The new provider |
| `unpairOidcProvider` | `POST /oidc-pairing/unpair` `{ providerId }` | `canPair` | `{ providerId, deletedAtProvider }` |
| `verifyOidcSignIn` | `POST /oidc-pairing/verify` `{ token }` | anyone with a token | `{ token, userId }`: the bearer session |
| `startOidcSignIn` | `GET /oidc-pairing/sign-in/:providerId` | a browser | A redirect ([sign-in](sign-in.md)) |

- `issuer` is `null` for a caller `canPair` turns away. `source` is `env` or `paired`. The list is in no set order.
- Providers in `ssoProvider` with no `source` were not written by this plugin. They are not listed, and unpairing one answers `NO_SUCH_PROVIDER`.
- Unpairing forgets the provider whatever the provider says, and `deletedAtProvider` tells how it went: `REMOVED`, `ALREADY_GONE`, `NOT_MANAGED`, `REFUSED` or `UNREACHABLE`. The account links made through it are deleted, so its users are linked again by verified address if it is paired again. The users and their sessions stay.

```ts
import { auth } from './auth.ts';

export async function pair(setupUrl: string, headers: Headers) {
  return auth.api.pairOidcProvider({ body: { setupUrl }, headers });
}

export async function unpair(providerId: string, headers: Headers) {
  const { deletedAtProvider } = await auth.api.unpairOidcProvider({ body: { providerId }, headers });
  console.log(`unpaired ${providerId}: ${deletedAtProvider}`);
}
```

Pass the caller's `headers`: they carry the session that `canPair` is asked about, and the address when `baseURL` is per request. [Errors](errors.md) has the refusals.

## GraphQL

Each endpoint above except `startOidcSignIn` has a documented response, so [`@cubicecho/graphql-better-auth`](https://github.com/cubicecho/graphql-better-auth) serves it as a typed field:

```ts
import { betterAuthGraphQL } from '@cubicecho/graphql-better-auth';
import { auth } from './auth.ts';

interface Context {
  headers: Headers;
  throttle(key: string): Promise<void>;
}

const THROTTLED = ['pairOidcProvider', 'verifyOidcSignIn'];

export const built = betterAuthGraphQL<Context>(auth, {
  headers: (ctx) => ctx.headers,
  include: ['listOidcProviders', 'pairOidcProvider', 'unpairOidcProvider', 'verifyOidcSignIn'],
  // better-auth's rate limiter never runs for auth.api calls.
  before: async ({ operation, context }) => {
    if (THROTTLED.includes(operation.name)) {
      await context.throttle(operation.name);
    }
  },
});
```

- `startOidcSignIn` has a path parameter, which leaves it to HTTP. Including it adds no field.
- Leave sso's own endpoints (`registerSSOProvider`, `getSSOProvider`, `signInSSO` and the rest) out of `include`. The plugin's rows have no owner, so they can't read, update or delete one.
- The code of a refusal is in `extensions.authCode`, and the HTTP status name in `extensions.code`.
