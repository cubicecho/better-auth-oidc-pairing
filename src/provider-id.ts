import { PASSWORD_PROVIDER_ID } from './consts.ts';
import { PAIRING_DEFAULTS, type PairingSettings } from './defaults.ts';

/** What a provider is called when its name has nothing a slug can be made of. */
const FALLBACK_SLUG = 'sso';
/** The first number put after a slug that is taken: `heautou-2`, as if the first were `-1`. */
const FIRST_SUFFIX = 2;

/**
 * Picks the id a newly paired provider is kept under: a slug of its name, numbered when taken. The id
 * is also the last part of its callback path, so it stays URL-safe.
 *
 * @param name - What the setup URL calls the provider.
 * @param taken - The ids already in use. The environment's id and the one passwords are kept under
 * always count as taken.
 * @param [overrides] - Settings to use instead of `PAIRING_DEFAULTS`.
 * @returns An id no provider has.
 */
export function providerIdFor(name: string, taken: Iterable<string>, overrides: Partial<PairingSettings> = {}): string {
  const { pinnedProviderId, providerIdMaxLength } = { ...PAIRING_DEFAULTS, ...overrides };
  const used = new Set([...taken, pinnedProviderId, PASSWORD_PROVIDER_ID]);
  const base = slug(name, providerIdMaxLength);
  let id = base;
  for (let suffix = FIRST_SUFFIX; used.has(id); suffix++) {
    const tail = `-${suffix}`;
    id = `${base.slice(0, providerIdMaxLength - tail.length)}${tail}`;
  }
  return id;
}

/**
 * Makes a URL-safe slug: lowercase ASCII letters and digits, with single dashes between words.
 *
 * @param name - The text.
 * @param maxLength - The longest the slug may be.
 * @returns The slug, or a fallback when the text has no letters or digits.
 */
function slug(name: string, maxLength: number): string {
  const words = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  const trimmed = words.slice(0, maxLength).replace(/^-+|-+$/g, '');
  return trimmed === '' ? FALLBACK_SLUG : trimmed;
}
