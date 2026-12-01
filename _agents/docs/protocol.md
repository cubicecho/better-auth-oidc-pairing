# The protocol on its own

How to parse a setup URL, register and delete a client, and move one to another redirect URI, as plain functions for an app that does not use the plugin.

```ts
import { deleteClient, PairingError, parseSetupUrl, type RegisteredClient, registerClient } from '@cubicecho/better-auth-oidc-pairing';

export async function pair(pasted: string): Promise<RegisteredClient> {
  try {
    const setup = parseSetupUrl(pasted);
    const { client } = await registerClient(setup, {
      clientName: 'my-app',
      redirectUri: 'https://app.example.com/callback',
    });
    return client; // Store it: it holds the client secret and the registration access token.
  } catch (error) {
    if (error instanceof PairingError) {
      console.error(`${error.reason}: ${error.message}`);
    }
    throw error;
  }
}

export async function unpair(client: RegisteredClient): Promise<void> {
  const outcome = await deleteClient(client);
  console.log(`deleted at the provider: ${outcome}`);
}
```

- A setup URL is `<issuer>#setup=<initial access token>&name=<what to call it>`. `parseSetupUrl` answers the issuer with no query, fragment or trailing slash.
- `registerClient` reads `<issuer>/.well-known/openid-configuration` and refuses a document that names another issuer, so the setup token only goes to the registration endpoint the issuer's own document names. It also answers `provider`, the endpoints it read.
- `discover(issuer)` does the first half alone. It takes the issuer with or without a trailing slash, and answers it as the document spells it, which is what to store: ID tokens are checked against it character for character.
- The stored `clientAuth` is what the provider registered, which may not be the `client_secret_basic` that was asked for. `clientSecret` is `null` for a public client.
- `deleteClient` never throws. It answers `REMOVED`, `ALREADY_GONE`, `NOT_MANAGED`, `REFUSED` or `UNREACHABLE`; forget the pairing whatever it says.
- Each takes `PAIRING_DEFAULTS` overrides as its last argument, such as `{ providerTimeoutMs: 5000 }`.

**The setup token is a credential.** It is in no error and in no return value but `SetupUrl.token`. Don't store or log it.

## Moving a client to another redirect URI

`updateClientRedirect` reads the client's metadata and writes it back with one redirect URI (RFC 7592). The provider may rotate the secret or the registration token, so store what it returns in place of the old client. The second argument may be a function of the redirect URIs the client has now:

```ts
import { type RegisteredClient, updateClientRedirect } from '@cubicecho/better-auth-oidc-pairing';

export async function move(client: RegisteredClient): Promise<RegisteredClient> {
  return updateClientRedirect(client, ([current]) => {
    const origin = new URL(current ?? 'https://app.example.com').origin;
    return `${origin}/api/auth/sso/callback/heautou`;
  });
}
```

It throws a `PairingError`: `NOT_MANAGED` with no registration access token or URI, `EXPIRED` when the provider no longer knows the client, and `REFUSED` or `NOT_A_PROVIDER` otherwise.
