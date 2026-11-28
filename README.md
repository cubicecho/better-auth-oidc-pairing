# @cubicecho/better-auth-oidc-pairing

Pair a [better-auth](https://better-auth.com) app with an OpenID Connect provider by pasting one setup URL,
instead of copying a client id, a secret and a redirect URI into its environment.

```
https://id.example.com/oidc#setup=<initial access token>&name=heautou
```

The app reads the issuer's discovery document, registers itself at the registration endpoint
(RFC 7591), and keeps the client. Unpairing deletes the client at the provider (RFC 7592).

**Status: in development.** The protocol functions below work. The better-auth plugin built on
`@better-auth/sso` is next; see [`.agents/plan.md`](.agents/plan.md).

## The protocol

```ts
import { deleteClient, parseSetupUrl, registerClient } from '@cubicecho/better-auth-oidc-pairing';

const setup = parseSetupUrl(pasted);
const { client, provider } = await registerClient(setup, {
  clientName: 'my-app',
  redirectUri: 'https://app.example.com/api/auth/sso/callback/oidc',
});
// Store `client`. It holds the client secret and the registration access token, so keep it out of any API.

const outcome = await deleteClient(client); // REMOVED, ALREADY_GONE, NOT_MANAGED, REFUSED or UNREACHABLE
// Forget the pairing whatever `outcome` says.
```

Failures are `PairingError`s with a `reason` (`BAD_URL`, `NOT_A_PROVIDER`, `NO_REGISTRATION`, `EXPIRED`,
`REFUSED`, `RATE_LIMITED`) and a message you can show the operator. The setup token is never in it.

## License

MIT
