import { describe, expect, it } from 'vitest';
import { PAIRING_DEFAULTS } from './defaults.ts';
import { PairingError, PairingFailure } from './errors.ts';
import { parseSetupUrl } from './setup-url.ts';

function failure(text: string): PairingFailure | undefined {
  try {
    parseSetupUrl(text);
  } catch (error) {
    return error instanceof PairingError ? error.reason : undefined;
  }
  return undefined;
}

describe('parseSetupUrl', () => {
  it('takes the issuer, token and name out of the URL', () => {
    expect(parseSetupUrl('  https://id.example.com/oidc/?x=1#setup=abc&name=heautou ')).toEqual({
      issuer: 'https://id.example.com/oidc',
      token: 'abc',
      name: 'heautou',
    });
  });

  it('names the provider with the default, or the fallback given, when the URL has no name', () => {
    expect(parseSetupUrl('https://id.example.com#setup=abc').name).toBe(PAIRING_DEFAULTS.providerName);
    expect(parseSetupUrl('https://id.example.com#setup=abc&name=%20', 'Sign in').name).toBe('Sign in');
  });

  it('refuses what is not a setup URL', () => {
    expect(failure('not a url')).toBe(PairingFailure.BadUrl);
    expect(failure('ftp://id.example.com#setup=abc')).toBe(PairingFailure.BadUrl);
    expect(failure('https://id.example.com')).toBe(PairingFailure.BadUrl);
    expect(failure('https://id.example.com#name=x')).toBe(PairingFailure.BadUrl);
  });

  it('never puts the token in its message', () => {
    expect(() => parseSetupUrl('ftp://id.example.com#setup=secret-token')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret-token') }),
    );
  });
});
