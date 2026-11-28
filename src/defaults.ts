/** Pairing with OIDC providers. */
export interface PairingSettings {
  /** How long one call to a provider may take before it counts as unreachable. */
  providerTimeoutMs: number;
  /** What the sign-in button calls a provider when its setup URL names none. */
  providerName: string;
  /** The id the environment's provider is kept under, and so the last part of its callback path. */
  pinnedProviderId: string;
  /** How many providers may be paired beside the environment's. */
  maxPairedProviders: number;
  /** The longest a paired provider's id may be, in characters. */
  providerIdMaxLength: number;
  /** How long the token a sign-in hands the app works: the hop from the callback to the app's page. */
  handOffTokenTtlMinutes: number;
}

/** The shipped values of `PairingSettings`. */
export const PAIRING_DEFAULTS: Readonly<PairingSettings> = Object.freeze({
  providerTimeoutMs: 10_000,
  providerName: 'SSO',
  pinnedProviderId: 'oidc',
  maxPairedProviders: 5,
  providerIdMaxLength: 40,
  handOffTokenTtlMinutes: 3,
});
