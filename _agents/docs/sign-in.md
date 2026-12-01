# The sign-in

What the login page renders, how a sign-in reaches the app, how to spend the one-time token, and the cookie alternative.

1. The login page lists the providers and renders a plain link per provider to `/api/auth/oidc-pairing/sign-in/<providerId>`. It is a full-page navigation, not a fetch: the route sets the state cookie and redirects to the provider.
2. After the provider, the browser lands on `signedInURL?token=…`.
3. That page calls `verifyOidcSignIn` once, and keeps the bearer token it answers.

A failed sign-in lands on `errorURL?error=<code>`, sometimes with `error_description` ([errors](errors.md#sign-in-failures)).

```tsx
import { useEffect, useRef, useState } from 'react';

interface Provider {
  providerId: string;
  name: string;
}

export function LoginLinks() {
  const [providers, setProviders] = useState<Provider[]>([]);
  useEffect(() => {
    fetch('/api/auth/oidc-pairing/providers')
      .then((response) => response.json())
      .then((body) => setProviders(body.providers));
  }, []);
  return providers.map(({ providerId, name }) => (
    <a key={providerId} href={`/api/auth/oidc-pairing/sign-in/${providerId}`}>
      Sign in with {name}
    </a>
  ));
}

/** The page at signedInURL. */
export function SignedIn({ onSession }: { onSession: (token: string) => void }) {
  const spent = useRef(false);
  useEffect(() => {
    if (spent.current) {
      return;
    }
    spent.current = true;
    const token = new URLSearchParams(window.location.search).get('token');
    fetch('/api/auth/oidc-pairing/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then((response) => response.json())
      .then((session) => onSession(session.token));
  }, [onSession]);
  return null;
}
```

- The token works once, and for `settings.handOffTokenTtlMinutes` (3 by default). A token that is unknown, spent or expired answers `INVALID_SIGN_IN`.
- The answer's `token` is the session. Send it as `Authorization: Bearer <token>`, which needs better-auth's `bearer()` plugin.
- Only the token's hash is stored, in better-auth's `verification` table. better-auth's `oneTimeToken` plugin is not needed.

## A session cookie instead

`handOff: 'cookie'` keeps better-auth's session cookie and redirects to `signedInURL` with no token. Use it when the app's API reads better-auth's cookie session. `verifyOidcSignIn` and `bearer()` are then not needed.

```ts
import { oidcPairingPlugins } from '@cubicecho/better-auth-oidc-pairing';

export const plugins = oidcPairingPlugins({
  clientName: 'my-app',
  canPair: () => false,
  handOff: 'cookie',
  signedInURL: '/',
  errorURL: '/login',
});
```

## What the provider has to send

The sign-in asks for `openid email profile`. The provider has to send a `sub` and an `email`, in the id token or from its userinfo endpoint. Without an address it ends in `?error=invalid_provider`. The id token is verified whenever the provider sends one. sso also accepts a token response with no id token and reads the user from the userinfo endpoint, and has no option to refuse that.
