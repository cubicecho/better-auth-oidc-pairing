# Errors

The codes the endpoints refuse with and what to do about each, the codes a failed sign-in lands on the login page with, and the errors the protocol functions throw.

## Refusals

Every refusal is a better-auth `APIError` whose `body.code` says why. Over HTTP it is `code` in the response body, and in graphql-better-auth `extensions.authCode`.

| Code | Status | When |
|---|---|---|
| `NOT_ALLOWED_TO_PAIR` | 403 | `canPair` said no |
| `ALREADY_PAIRED` | 409 | The issuer is already a provider here, from the environment or paired |
| `TOO_MANY_PROVIDERS` | 400 | `maxPairedProviders` are paired |
| `NO_SUCH_PROVIDER` | 404 | Unpairing an id this plugin doesn't keep |
| `SET_BY_ENVIRONMENT` | 403 | Unpairing the environment's provider |
| `INVALID_SIGN_IN` | 400 | A one-time token that is unknown, spent or expired |
| `BAD_URL` | 400 | The text is not a setup URL |
| `NOT_A_PROVIDER` | 400 | Nothing answers as an OIDC provider, its discovery document names another issuer, or lacks an endpoint or has one that is not a URL, or its answer makes no sense |
| `NO_REGISTRATION` | 400 | The provider has no registration endpoint |
| `EXPIRED` | 400 | The setup URL has expired, was used already or was cancelled |
| `REFUSED` | 400 | The provider would not register the app, or registered it with no client secret |
| `RATE_LIMITED` | 429 | The provider is turning requests away |

The first six, and `sign_in_failed`, are `OidcPairingErrorCode`. The rest are `PairingFailure`. Messages are sentences to show the operator, and none contains the setup token.

```ts
import { OidcPairingErrorCode, PairingFailure } from '@cubicecho/better-auth-oidc-pairing';
import { isAPIError } from 'better-auth/api';
import { auth } from './auth.ts';

export async function pair(setupUrl: string, headers: Headers): Promise<string> {
  try {
    const { name } = await auth.api.pairOidcProvider({ body: { setupUrl }, headers });
    return `Paired with ${name}.`;
  } catch (error) {
    if (isAPIError(error) === false) {
      throw error;
    }
    if (error.body?.code === PairingFailure.Expired) {
      return 'Ask your provider for a new setup URL.';
    }
    if (error.body?.code === OidcPairingErrorCode.AlreadyPaired) {
      return 'That provider is paired already.';
    }
    return error.message;
  }
}
```

## Sign-in failures

A sign-in fails in the browser, so it lands on `errorURL?error=<code>`:

| `error` | When |
|---|---|
| `sign_in_failed` | The sign-in could not start and nothing better is known, such as an unknown provider id |
| `discovery_private_host` | It could not start because the provider is on a private host nothing trusts ([one process per database](common-mistakes.md#running-more-than-one-server-process-per-database)) |
| `issuer_mismatch` | The environment's provider has an `issuer` its discovery document doesn't name |
| `invalid_provider` | The provider's answer was refused: no address, or a token that does not verify. `error_description` says which |
| `account not linked` | An account has the address, and linking to it is refused ([account linking](options.md#account-linking)) |
| `state_mismatch` | The state cookie is missing, so the sign-in was finished in another browser or never started here |

Others come from `@better-auth/sso` and better-auth. Show a generic message for a code you don't know.

## PairingError

The [protocol](protocol.md) functions throw a `PairingError`, whose `reason` is a `PairingFailure`. `NOT_MANAGED` comes only from `updateClientRedirect`: the pairing has no registration access token.
