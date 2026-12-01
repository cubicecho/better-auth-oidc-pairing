# Install and wire it up

What to install, the plugins to add, the column that has to be nullable, the two browser routes to forward, and the check to run at boot.

- [The auth instance](#the-auth-instance)
- [Database](#database)
- [Routes](#routes)
- [At boot](#at-boot)
- [Pick a page](#pick-a-page)

```sh
npm install @cubicecho/better-auth-oidc-pairing better-auth @better-auth/sso
```

`better-auth` and `@better-auth/sso` are peer dependencies, `>=1.7.28 <1.8.0`, and move together. Keep to that range: the plugin relies on better-auth internals. Node 22 or later, ESM only.

## The auth instance

```ts
// auth.ts
import { DatabaseSync } from 'node:sqlite';
import { oidcPairingPlugins } from '@cubicecho/better-auth-oidc-pairing';
import type { BetterAuthPlugin } from 'better-auth';
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';

const database = new DatabaseSync('app.db');

const ownerlessProviders = {
  id: 'ownerless-providers',
  schema: { ssoProvider: { fields: { userId: { type: 'string', required: false } } } },
} satisfies BetterAuthPlugin;

export const auth = betterAuth({
  baseURL: 'https://app.example.com',
  secret: process.env.BETTER_AUTH_SECRET,
  database,
  plugins: [
    bearer(),
    ...oidcPairingPlugins({
      clientName: 'my-app',
      canPair: ({ userId }) => {
        const owner = database.prepare('SELECT id FROM user ORDER BY createdAt LIMIT 1').get();
        return owner === undefined || owner.id === userId;
      },
      pinned: null,
      signedInURL: '/auth/sso',
      errorURL: '/login',
    }),
    ownerlessProviders,
  ],
});
```

- `oidcPairingPlugins` returns `sso()` set up for pairing, then the pairing plugin. Don't add another `sso()`. Its second argument takes `sso()`'s other options.
- It sets `providersLimit: 0` (so `/sso/register` is closed and pairing is the only way in) and `trustEmailVerified: true`. Passing either has no effect.
- `bearer()` is what makes the session token that a sign-in ends in work as `Authorization: Bearer`. Leave it out only with `handOff: 'cookie'` ([sign-in](sign-in.md)).
- Only `true` from `canPair` is a yes. It decides who can add a way to sign in to everyone's account ([options](options.md#who-may-pair)).
- `pinned` is the provider from the app's environment ([environment provider](environment-provider.md)).
- `signedInURL` and `errorURL` take a full URL, or a path on the origin the request came in on.

## Database

Providers are rows of `@better-auth/sso`'s `ssoProvider` table, with four nullable columns the plugin adds: `name`, `source` (`env` or `paired`), `registrationAccessToken` and `registrationClientUri`. Generate or migrate the schema as for any better-auth plugin.

**`ssoProvider.userId` has to be nullable.** The rows have no owner, and `sso()` declares the column as required, so a schema generated without `ownerlessProviders` refuses every pairing and the environment's provider with a `NOT NULL` error. `sso()`'s own `schema.ssoProvider.additionalFields` cannot change it: it throws on a built-in field. In a schema written by hand, drop the `NOT NULL` there.

With one of better-auth's built-in adapters, this makes the tables:

```ts
import { getMigrations } from 'better-auth/db/migration';
import { auth } from './auth.ts';

const { runMigrations } = await getMigrations(auth.options);
await runMigrations();
```

**`ssoProvider` holds client secrets and registration tokens.** Keep it out of any API generated from your schema.

## Routes

Two routes are browser redirects and stay HTTP, so forward them to `auth.handler` even when everything else goes over GraphQL:

| Route | What it is |
|---|---|
| `GET /api/auth/oidc-pairing/sign-in/:providerId` | What a login button links to. Sends the browser to the provider |
| `GET /api/auth/sso/callback/:providerId` | Where the provider sends the browser back. The redirect URI each pairing registers |

```ts
import { createServer } from 'node:http';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth.ts';

const handleAuth = toNodeHandler(auth);

createServer((req, res) => {
  if (req.url?.startsWith('/api/auth/')) {
    return handleAuth(req, res);
  }
  res.writeHead(404).end();
}).listen(3000);
```

The other [endpoints](endpoints.md) can go over the same handler or through `auth.api`.

## At boot

```ts
import { auth } from './auth.ts';

await auth.api.listOidcProviders({});
```

Building the instance touches no database. This call writes the environment's provider and trusts the stored ones, so a bad database fails here and not at the first sign-in. With a per-request `baseURL` (`allowedHosts`), give `baseURL` a `fallback`, or the call throws: there is no request to take the address from.

## Pick a page

| The task | Read |
|---|---|
| A provider from the environment, or an instance used only for codegen | [Environment provider](environment-provider.md) |
| Who may pair, more metadata, hooks, limits | [Options](options.md) |
| Calling the endpoints, GraphQL | [Endpoints](endpoints.md) |
| The login page and the page after it | [Sign-in](sign-in.md) |
| Telling the operator what went wrong | [Errors](errors.md) |
| Registering clients without the plugin | [Protocol](protocol.md) |
| An app on `genericOAuth` | [Migrating](migrating-from-genericoauth.md) |

Read [common mistakes](common-mistakes.md) in every case.
