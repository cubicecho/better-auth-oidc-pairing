import { PAIRING_DEFAULTS } from './defaults.ts';
import { PairingError, PairingFailure } from './errors.ts';

// A setup URL is what a provider (heautou, or any that does Dynamic Client Registration) hands its
// admin to pair an app:
//
//   <issuer>#setup=<initial access token>&name=<what to call it>
//
// The token is in the fragment so it never reaches a server log on the way.

/** A setup URL, taken apart. */
export interface SetupUrl {
  /** The issuer, with no query, fragment or trailing slash. */
  issuer: string;
  /** The initial access token registration is authorized with. A credential: never log or store it. */
  token: string;
  /** What the sign-in button calls the provider. */
  name: string;
}

const WEB_SCHEMES = ['https:', 'http:'];

/**
 * Takes a setup URL apart.
 *
 * @param text - What was pasted.
 * @param [fallbackName] - The name when the URL gives none. Defaults to `PAIRING_DEFAULTS.providerName`.
 * @returns The issuer, the initial access token and the provider's name.
 * @throws A `PairingError` (`BAD_URL`) when the text is not a setup URL.
 */
export function parseSetupUrl(text: string, fallbackName: string = PAIRING_DEFAULTS.providerName): SetupUrl {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new PairingError(PairingFailure.BadUrl, 'That is not a URL. Paste the setup URL your provider gave you.');
  }
  const isWebUrl = WEB_SCHEMES.includes(url.protocol);
  if (isWebUrl === false) {
    throw new PairingError(PairingFailure.BadUrl, 'A setup URL starts with https://.');
  }
  const params = new URLSearchParams(url.hash.slice(1));
  const token = params.get('setup');
  if (!token) {
    throw new PairingError(
      PairingFailure.BadUrl,
      'That URL has no setup token. Copy the whole setup URL from your provider.',
    );
  }
  url.hash = '';
  url.search = '';
  return {
    issuer: trimTrailingSlashes(url.toString()),
    token,
    name: params.get('name')?.trim() || fallbackName,
  };
}

/**
 * Drops the slashes at the end of a URL, so two spellings of one issuer compare equal.
 *
 * @param url - The URL.
 * @returns The URL without trailing slashes.
 */
export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}
