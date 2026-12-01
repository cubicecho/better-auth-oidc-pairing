# Options for pairing

Who may pair, the extra client metadata to register, the hooks around a pairing, the settings and their defaults, and how ids and account names are picked.

- [Who may pair](#who-may-pair)
- [Client metadata](#client-metadata)
- [afterPair and afterUnpair](#afterpair-and-afterunpair)
- [Settings](#settings)
- [Provider ids](#provider-ids)
- [Account names](#account-names)
- [Account linking](#account-linking)
- [Options for sso()](#options-for-sso)

## Who may pair

`canPair({ userId })` decides who may pair and unpair, and who sees issuer URLs. `userId` is `null` for a caller with no session. It may be async. Only `true` is a yes.

Every provider can sign in as any address it vouches for, so whoever can pair can sign in as anyone. Let in an owner or an admin, plus anyone while there are no accounts on a new instance:

```ts
import { DatabaseSync } from 'node:sqlite';
import type { OidcPairingOptions } from '@cubicecho/better-auth-oidc-pairing';

const database = new DatabaseSync('app.db');

export const canPair: OidcPairingOptions['canPair'] = ({ userId }) => {
  const owner = database.prepare('SELECT id FROM user ORDER BY createdAt LIMIT 1').get();
  return owner === undefined || owner.id === userId;
};
```

## Client metadata

`clientMetadata` is more RFC 7591 metadata to register with each provider: an object, or a function of the base URL the pairing request came in on. That base URL includes better-auth's path (`https://app.example.com/api/auth`).

```ts
import type { OidcPairingOptions } from '@cubicecho/better-auth-oidc-pairing';

export const clientMetadata: OidcPairingOptions['clientMetadata'] = ({ baseURL }) => ({
  client_uri: new URL(baseURL).origin,
  logo_uri: 'https://app.example.com/logo.png',
});
```

`client_name`, `redirect_uris`, `token_endpoint_auth_method`, `grant_types` and `response_types` stay the plugin's.

## afterPair and afterUnpair

`afterPair` runs once a provider is registered and stored, before the pairing answers. `setup.token` is the setup token, for registering more clients with it. Never store or log it. `provider.document` is the whole discovery document.

```ts
import { deleteClient, type OidcPairingOptions, registerClient, type RegisteredClient } from '@cubicecho/better-auth-oidc-pairing';

const extraClients = new Map<string, RegisteredClient>();

export const afterPair: OidcPairingOptions['afterPair'] = async ({ providerId, setup }) => {
  const { client } = await registerClient(setup, {
    clientName: 'my-app (cli)',
    redirectUri: 'http://127.0.0.1/callback',
  });
  extraClients.set(providerId, client);
};

export const afterUnpair: OidcPairingOptions['afterUnpair'] = async ({ providerId }) => {
  const client = extraClients.get(providerId);
  if (client) {
    await deleteClient(client);
    extraClients.delete(providerId);
  }
};
```

- If `afterPair` throws, the pairing is undone: the row is deleted and the client is deleted at the provider. A `PairingError` becomes an `APIError` with its reason as the code; any other error is passed on.
- If `afterUnpair` throws, it goes to better-auth's logger and the unpairing still answers.
- Whether a provider accepts one setup token twice is the provider's rule.

## Settings

`settings` overrides any of `PAIRING_DEFAULTS`:

| Setting | Default | What it is |
|---|---|---|
| `providerTimeoutMs` | 10 000 | How long one call to a provider may take |
| `providerName` | `SSO` | The button's label when a setup URL has no `name` |
| `pinnedProviderId` | `oidc` | The environment's provider's id |
| `maxPairedProviders` | 5 | How many may be paired beside it |
| `providerIdMaxLength` | 40 | The longest id a pairing gets |
| `handOffTokenTtlMinutes` | 3 | How long the one-time token works |

```ts
import { oidcPairingPlugins, PAIRING_DEFAULTS } from '@cubicecho/better-auth-oidc-pairing';

export const plugins = oidcPairingPlugins({
  clientName: 'my-app',
  canPair: () => false,
  signedInURL: '/auth/sso',
  errorURL: '/login',
  settings: { maxPairedProviders: 2, providerTimeoutMs: PAIRING_DEFAULTS.providerTimeoutMs / 2 },
});
```

## Provider ids

A pairing's id is a slug of the setup URL's `name` (`Heautou (Home)` is `heautou-home`), with `-2`, `-3` and so on while it is taken, and `sso` when the name has no letters or digits. It is the last part of the pairing's callback path. `oidc` is never given to a pairing.

## Account names

A new account takes the provider's `name` claim, else `preferred_username`, else the part of the address before the `@`. sso reads only `name`, so the rest is filled in from sso's `provisionUser` right after the account is made. An app's own `provisionUser` (in the second argument) runs after that and sees the name.

## Account linking

The plugin defaults `account.accountLinking.requireLocalEmailVerified` to `false`: a provider that sends `email_verified: true` signs in to the account that has the address, even if this app never checked it. Set it to `true` to refuse accounts whose address this app has not verified:

```ts
import type { BetterAuthOptions } from 'better-auth';

export const account: BetterAuthOptions['account'] = {
  accountLinking: { requireLocalEmailVerified: true },
};
```

better-auth finds a user by the provider's id and the subject, whatever the issuer. So the links under an id are deleted when its provider is unpaired, when the environment's provider moves to another issuer, and by `pinned: null`. A pairing never takes an id that has links, that a social provider has, or `credential`.

A provider that does not send `email_verified: true` can make a new account, but is never linked to an existing one by address. Both refusals land on `errorURL?error=account+not+linked`.

`accountLinking.trustedProviders` has no effect on these sign-ins: sso ignores it.

## Options for sso()

```ts
import { oidcPairingPlugins } from '@cubicecho/better-auth-oidc-pairing';

export const plugins = oidcPairingPlugins(
  { clientName: 'my-app', canPair: () => false, signedInURL: '/auth/sso', errorURL: '/login' },
  { provisionUser: async ({ user }) => console.log(`new account: ${user.id}`) },
);
```

Leave `redirectURI` out: the plugin registers `/sso/callback/<providerId>` at each provider, and sso would send another.
