// Naming a new account. `@better-auth/sso` reads one claim for the name (`name`), and an account from a
// provider that sends none would be named "". Each row this package writes asks sso to carry
// `preferred_username` along too (`CLAIM_MAPPING`). better-auth drops claims the user schema has no
// column for before the account is written, so the name is filled in just after, from sso's
// `provisionUser`: the provider's `preferred_username`, else the address's local part.

/** The key sso puts `preferred_username` under in the user info it hands `provisionUser`. */
export const USERNAME_FIELD = 'oidcPairingUsername';

/** The `mapping` every provider row carries in its `oidcConfig`. */
export const CLAIM_MAPPING = { extraFields: { [USERNAME_FIELD]: 'preferred_username' } } as const;

/**
 * Works out the name for an account that has none.
 *
 * @param user - The account as created.
 * @param userInfo - What sso read from the provider.
 * @returns The name to give it, or null when it has one already.
 */
export function fallbackName(
  user: { name?: unknown; email: string },
  userInfo: Record<string, unknown>,
): string | null {
  if (nonBlank(user.name) !== null) {
    return null;
  }
  return nonBlank(userInfo[USERNAME_FIELD]) ?? user.email.split('@')[0] ?? '';
}

/**
 * Reads a claim as a name.
 *
 * @param value - The claim.
 * @returns It trimmed, or null when it is not a string or is blank.
 */
function nonBlank(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? null : trimmed;
}
