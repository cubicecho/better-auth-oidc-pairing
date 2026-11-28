/** Pairing with an OIDC provider. */
export interface PairingSettings {
  /** How long one call to the provider may take before it counts as unreachable. */
  providerTimeoutMs: number;
  /** What the sign-in button calls the provider when the setup URL names none. */
  providerName: string;
  /** The id the paired provider is kept under, and so the last part of its callback path. */
  providerId: string;
}

/** The shipped values of `PairingSettings`. */
export const PAIRING_DEFAULTS: Readonly<PairingSettings> = Object.freeze({
  providerTimeoutMs: 10_000,
  providerName: 'SSO',
  providerId: 'oidc',
});
