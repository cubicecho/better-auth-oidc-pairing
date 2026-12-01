# Moving over from genericOAuth

How an app that kept a pairing in its own table and signed in with better-auth's genericOAuth plugin moves the pairing and the environment's provider to this plugin.

Move the pairing once, before the first request: the plugin reads the rows to trust at the first request, and a row written behind its back later is not trusted until the next start, pairing or unpairing.

```ts
import {
  discover,
  PairingError,
  pairedProviderRow,
  providerIdFor,
  type RegisteredClient,
  updateClientRedirect,
} from '@cubicecho/better-auth-oidc-pairing';
import { auth } from './auth.ts';

const APP_URL = 'https://app.example.com';

/** Moves a stored pairing. Answers its new id, or null when the instance has to pair again. */
export async function movePairing(old: RegisteredClient, name: string): Promise<string | null> {
  const { adapter } = await auth.$context;
  const rows = await adapter.findMany<{ providerId: string }>({ model: 'ssoProvider' });
  const providerId = providerIdFor(name, rows.map((row) => row.providerId));
  try {
    const provider = await discover(old.issuer);
    const client = await updateClientRedirect(old, `${APP_URL}/api/auth/sso/callback/${providerId}`);
    const { clientSecret } = client;
    if (clientSecret === null) {
      return null;
    }
    const row = pairedProviderRow(providerId, name, { ...client, clientSecret }, provider);
    await adapter.create({ model: 'ssoProvider', data: { ...row } });
    return providerId;
  } catch (error) {
    if (error instanceof PairingError) {
      console.error(`Pair this provider again: ${error.message}`);
      return null;
    }
    throw error;
  }
}
```

1. Run it for the stored pairing, then drop the old row. Store nothing from before the call: the provider may have rotated the secret or the registration token, and the row holds the new ones.
2. Pass the environment's provider as [`pinned`](environment-provider.md). An instance with both keeps both.
3. Remove `genericOAuth`, and `oneTimeToken` if it only served this.

## Tell operators to register the new redirect URI

The environment's provider's redirect URI is now `<baseURL>/sso/callback/oidc`. An alias route at the old `/api/auth/callback/oidc` does not help: sso sends the new URI as `redirect_uri`, and a provider refuses any it doesn't have registered.

## Accounts

A user whose account was made under another provider id is linked by address at the first sign-in, which needs the provider to send `email_verified: true` ([account linking](options.md#account-linking)). Links under `oidc` carry on for the environment's provider, so delete any that belonged to the pairing unless both are the same issuer.

A public client has to become a confidential one: `@better-auth/sso` needs a client secret.
