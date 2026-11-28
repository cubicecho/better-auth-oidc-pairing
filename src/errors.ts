/** Why pairing failed, so the app can say what to do next. */
export const PairingFailure = {
  /** The text is not a setup URL. */
  BadUrl: 'BAD_URL',
  /** Nothing at the URL answers as an OIDC provider, or its discovery document names another issuer. */
  NotAProvider: 'NOT_A_PROVIDER',
  /** The provider has no registration endpoint. */
  NoRegistration: 'NO_REGISTRATION',
  /** The setup URL has expired, was used already, or was cancelled. */
  Expired: 'EXPIRED',
  /** The provider would not register the app as described. */
  Refused: 'REFUSED',
  /** The provider is turning requests away for now. */
  RateLimited: 'RATE_LIMITED',
  /** The pairing has no registration access token, so its client cannot be changed at the provider. */
  NotManaged: 'NOT_MANAGED',
} as const;
/** One of the values in `PairingFailure`. */
export type PairingFailure = (typeof PairingFailure)[keyof typeof PairingFailure];

/**
 * A pairing that did not happen, and why. The message is a sentence the operator can act on, and
 * never contains the setup token.
 */
export class PairingError extends Error {
  /** Why it failed. */
  readonly reason: PairingFailure;

  /**
   * Makes the error.
   *
   * @param reason - Why pairing failed.
   * @param message - What to tell the operator.
   */
  constructor(reason: PairingFailure, message: string) {
    super(message);
    this.name = 'PairingError';
    this.reason = reason;
  }
}
