import { describe, expect, it } from 'vitest';
import { PAIRING_DEFAULTS } from './defaults.ts';
import { providerIdFor } from './provider-id.ts';

describe('providerIdFor', () => {
  it('makes a URL-safe slug of the name', () => {
    expect(providerIdFor('  Heautou (Home) ', [])).toBe('heautou-home');
    expect(providerIdFor('Café SSO', [])).toBe('cafe-sso');
    expect(providerIdFor('!!!', [])).toBe('sso');
  });

  it('numbers a slug that is taken, and never answers the environment provider id', () => {
    expect(providerIdFor('heautou', ['heautou'])).toBe('heautou-2');
    expect(providerIdFor('heautou', ['heautou', 'heautou-2'])).toBe('heautou-3');
    expect(providerIdFor(PAIRING_DEFAULTS.pinnedProviderId, [])).toBe(`${PAIRING_DEFAULTS.pinnedProviderId}-2`);
  });

  it('never answers the id passwords are kept under', () => {
    expect(providerIdFor('Credential', [])).toBe('credential-2');
  });

  it('keeps to the length limit, numbered or not', () => {
    const long = 'a'.repeat(100);
    const first = providerIdFor(long, [], { providerIdMaxLength: 10 });
    expect(first).toBe('a'.repeat(10));
    expect(providerIdFor(long, [first], { providerIdMaxLength: 10 })).toBe(`${'a'.repeat(8)}-2`);
  });
});
