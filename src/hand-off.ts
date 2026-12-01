import { createHash, randomBytes } from 'node:crypto';
import type { AuthContext } from 'better-auth';
import { MS_PER_MINUTE } from './consts.ts';

// How a sign-in reaches the app (plan, D3). The callback opens a session, and instead of a session
// cookie the browser is sent to the app with a one-time token, which the app spends over its own API
// for the bearer session. The session never rides in a URL and never becomes a cookie.

/** How a finished sign-in reaches the app. */
export const HandOff = {
  /** Redirect to `signedInURL?token=…`, a token the app spends with `verifyOidcSignIn`. */
  OneTimeToken: 'one-time-token',
  /** Leave better-auth's session cookie and redirect as it does. */
  Cookie: 'cookie',
} as const;
/** One of the values in `HandOff`. */
export type HandOff = (typeof HandOff)[keyof typeof HandOff];

/** Where the tokens are kept in better-auth's verification table, before their hash. */
const IDENTIFIER_PREFIX = 'oidc-pairing-sign-in:';
/** Bytes of randomness in a token. */
const TOKEN_BYTES = 32;

/** What better-auth ends the name of each piece with, of a cookie too large for one. */
const COOKIE_PIECE = /\.\d+$/;

type InternalAdapter = AuthContext['internalAdapter'];

/**
 * Mints a one-time token for a session. Only its hash is stored.
 *
 * @param adapter - better-auth's internal adapter.
 * @param sessionToken - The session the token stands for.
 * @param ttlMinutes - How long the token works.
 * @returns The token, for the redirect.
 */
export async function mintHandOffToken(
  adapter: InternalAdapter,
  sessionToken: string,
  ttlMinutes: number,
): Promise<string> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  await adapter.createVerificationValue({
    identifier: identifierFor(token),
    value: sessionToken,
    expiresAt: new Date(Date.now() + ttlMinutes * MS_PER_MINUTE),
  });
  return token;
}

/**
 * Spends a one-time token.
 *
 * @param adapter - better-auth's internal adapter.
 * @param token - The token from the redirect.
 * @returns The session token it stood for, or null when it is unknown, spent or expired.
 */
export async function consumeHandOffToken(adapter: InternalAdapter, token: string): Promise<string | null> {
  const stored = await adapter.consumeVerificationValue(identifierFor(token));
  const isLive = stored !== null && stored.expiresAt > new Date();
  return isLive ? stored.value : null;
}

/**
 * Takes the session's cookies off a response, in pieces or whole, keeping every other cookie (the sign-in state's expiry
 * still has to reach the browser).
 *
 * @param headers - The response headers, changed in place.
 * @param sessionCookieNames - The names of better-auth's session cookies.
 */
export function stripSessionCookies(headers: Headers, sessionCookieNames: string[]): void {
  const kept = headers.getSetCookie().filter((cookie) => {
    const name = cookie.slice(0, cookie.indexOf('='));
    const isSession = [name, name.replace(COOKIE_PIECE, '')].some((one) => sessionCookieNames.includes(one));
    return isSession === false;
  });
  headers.delete('set-cookie');
  for (const cookie of kept) {
    headers.append('set-cookie', cookie);
  }
}

/**
 * Names where a token is stored: a hash, so the table never holds a token that works.
 *
 * @param token - The token.
 * @returns The verification identifier.
 */
function identifierFor(token: string): string {
  return `${IDENTIFIER_PREFIX}${createHash('sha256').update(token).digest('base64url')}`;
}
