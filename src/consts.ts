/** Where an issuer serves its OpenID Connect discovery document, under its own URL. */
export const DISCOVERY_PATH = '/.well-known/openid-configuration';

/** The scopes every sign-in asks for: who the user is, and the address accounts are linked by. */
export const OIDC_SCOPES = Object.freeze(['openid', 'email', 'profile']);

/** The model `@better-auth/sso` keeps providers in. */
export const SSO_PROVIDER_MODEL = 'ssoProvider';

/** Where `@better-auth/sso` serves a provider's callback, under better-auth's base URL. */
export const SSO_CALLBACK_PATH = '/sso/callback';

/** Milliseconds in one minute. */
export const MS_PER_MINUTE = 60_000;

/** The HTTP statuses a provider's answers are read by. */
export const HttpStatus = {
  BadRequest: 400,
  Unauthorized: 401,
  NotFound: 404,
  TooManyRequests: 429,
} as const;
/** One of the values in `HttpStatus`. */
export type HttpStatus = (typeof HttpStatus)[keyof typeof HttpStatus];
