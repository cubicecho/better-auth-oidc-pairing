/** Where an issuer serves its OpenID Connect discovery document, under its own URL. */
export const DISCOVERY_PATH = '/.well-known/openid-configuration';

/** The HTTP statuses a provider's answers are read by. */
export const HttpStatus = {
  BadRequest: 400,
  Unauthorized: 401,
  NotFound: 404,
  TooManyRequests: 429,
} as const;
/** One of the values in `HttpStatus`. */
export type HttpStatus = (typeof HttpStatus)[keyof typeof HttpStatus];
