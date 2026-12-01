import type { AuthContext } from 'better-auth';
import * as z from 'zod';
import { ACCOUNT_MODEL, DISCOVERY_PATH, OIDC_SCOPES, PASSWORD_PROVIDER_ID, SSO_PROVIDER_MODEL } from './consts.ts';
import type { PairingSettings } from './defaults.ts';
import { CLAIM_MAPPING } from './names.ts';
import { providerIdFor } from './provider-id.ts';
import type { ClientAuthMethod, ProviderMetadata, RegisteredClient } from './registration.ts';
import { trimTrailingSlashes } from './setup-url.ts';

// The providers this package keeps, as rows of @better-auth/sso's `ssoProvider` table, with the
// columns the plugin adds to it (`PROVIDER_FIELDS`). A row with no `source` was made some other way
// and is left alone.

/** Where a provider came from. */
export const ProviderSource = {
  /** The app's environment (`pinned`): fixed, and rewritten at the first request of each start. */
  Env: 'env',
  /** A setup URL, pasted by someone `canPair` let in. */
  Paired: 'paired',
} as const;
/** One of the values in `ProviderSource`. */
export type ProviderSource = (typeof ProviderSource)[keyof typeof ProviderSource];

/** The columns this package adds to `ssoProvider`, as a better-auth plugin schema. */
export const PROVIDER_FIELDS = {
  name: { type: 'string', required: false },
  source: { type: 'string', required: false },
  registrationAccessToken: { type: 'string', required: false, returned: false },
  registrationClientUri: { type: 'string', required: false, returned: false },
} as const;

const storedRowSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  issuer: z.string(),
  oidcConfig: z.string().nullish(),
  name: z.string().nullish(),
  source: z.enum([ProviderSource.Env, ProviderSource.Paired]),
  registrationAccessToken: z.string().nullish(),
  registrationClientUri: z.string().nullish(),
});

/** The part of the stored `oidcConfig` this package reads back: where the provider is fetched from. */
const storedEndpointsSchema = z.object({
  tokenEndpoint: z.string().optional(),
  jwksEndpoint: z.string().optional(),
  userInfoEndpoint: z.string().optional(),
  discoveryEndpoint: z.string().optional(),
});

/** A provider this package keeps. */
export interface StoredProvider {
  /** The row's own id. */
  id: string;
  providerId: string;
  issuer: string;
  name: string;
  source: ProviderSource;
  /** Every origin a sign-in through it fetches from. */
  origins: string[];
  registrationAccessToken: string | null;
  registrationClientUri: string | null;
}

/** The environment's provider, as the app read it from its own environment. */
export interface PinnedProvider {
  issuer: string;
  clientId: string;
  clientSecret: string;
  clientAuth: ClientAuthMethod;
  /** What the sign-in button calls it. */
  name: string;
}

type Adapter = AuthContext['adapter'];

/**
 * Lists the providers this package keeps.
 *
 * @param adapter - better-auth's adapter.
 * @returns Every row with a `source`, in no set order.
 */
export async function listProviders(adapter: Adapter): Promise<StoredProvider[]> {
  const rows = await adapter.findMany<Record<string, unknown>>({ model: SSO_PROVIDER_MODEL });
  return rows.flatMap((row) => {
    const parsed = storedRowSchema.safeParse(row);
    return parsed.success ? [toStoredProvider(parsed.data)] : [];
  });
}

/**
 * Reads the provider kept under an id.
 *
 * @param adapter - better-auth's adapter.
 * @param providerId - The provider's id.
 * @returns The provider, or null when there is none or the row is not this package's.
 */
export async function findProvider(adapter: Adapter, providerId: string): Promise<StoredProvider | null> {
  const row = await adapter.findOne<Record<string, unknown>>({
    model: SSO_PROVIDER_MODEL,
    where: [{ field: 'providerId', value: providerId }],
  });
  const parsed = storedRowSchema.safeParse(row);
  return parsed.success ? toStoredProvider(parsed.data) : null;
}

/**
 * Picks the id for a newly paired provider: one no `ssoProvider` row has, this package's or not, no other
 * sign-in method has, and no account link is under. better-auth knows a user by the link's provider id and
 * the subject, whatever the issuer, so a link left under the id would sign someone else in.
 *
 * @param context - The instance's context.
 * @param name - What the setup URL calls the provider.
 * @param settings - The plugin's settings.
 * @returns The id.
 */
export async function unusedProviderId(context: AuthContext, name: string, settings: PairingSettings): Promise<string> {
  const { adapter, socialProviders } = context;
  const rows = await adapter.findMany<Record<string, unknown>>({ model: SSO_PROVIDER_MODEL });
  const taken = rows.flatMap((row) => (typeof row.providerId === 'string' ? [row.providerId] : []));
  taken.push(...socialProviders.map((provider) => provider.id));
  let providerId = providerIdFor(name, taken, settings);
  while (await hasAccountLinks(adapter, providerId)) {
    taken.push(providerId);
    providerId = providerIdFor(name, taken, settings);
  }
  return providerId;
}

/**
 * Tells whether any account is linked under a provider id.
 *
 * @param adapter - better-auth's adapter.
 * @param providerId - The id.
 * @returns Whether one is.
 */
async function hasAccountLinks(adapter: Adapter, providerId: string): Promise<boolean> {
  const link = await adapter.findOne({ model: ACCOUNT_MODEL, where: [{ field: 'providerId', value: providerId }] });
  return link !== null;
}

/**
 * Deletes the account links under a provider id, so that whoever the id means next starts with none. The
 * users stay, and are linked again by verified address. Passwords are never deleted.
 *
 * @param adapter - better-auth's adapter.
 * @param providerId - The id.
 */
async function deleteAccountLinks(adapter: Adapter, providerId: string): Promise<void> {
  if (providerId === PASSWORD_PROVIDER_ID) {
    return;
  }
  await adapter.deleteMany({ model: ACCOUNT_MODEL, where: [{ field: 'providerId', value: providerId }] });
}

/** A paired provider as an `ssoProvider` row: what `pairedProviderRow` builds. */
export interface PairedProviderRow {
  providerId: string;
  issuer: string;
  domain: string;
  name: string;
  source: ProviderSource;
  registrationAccessToken: string | null;
  registrationClientUri: string | null;
  /** JSON, in the shape `@better-auth/sso` reads. */
  oidcConfig: string;
}

/**
 * Builds the `ssoProvider` row for a paired provider, with every endpoint filled in so a sign-in never has
 * to discover them. Exported for an app that moves an existing pairing over with its own database client.
 *
 * @param providerId - The id picked for it (`providerIdFor`).
 * @param name - What the sign-in button calls it.
 * @param client - The client the provider registered. It must have a secret.
 * @param provider - What the provider's discovery document said.
 * @returns The row's columns, by better-auth's field names.
 */
export function pairedProviderRow(
  providerId: string,
  name: string,
  client: RegisteredClient & { clientSecret: string },
  provider: ProviderMetadata,
): PairedProviderRow {
  return {
    providerId,
    issuer: client.issuer,
    domain: new URL(client.issuer).hostname,
    name,
    source: ProviderSource.Paired,
    registrationAccessToken: client.registrationAccessToken,
    registrationClientUri: client.registrationClientUri,
    oidcConfig: JSON.stringify({
      issuer: client.issuer,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      tokenEndpointAuthentication: client.clientAuth,
      authorizationEndpoint: provider.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint,
      jwksEndpoint: provider.jwksUri,
      userInfoEndpoint: provider.userinfoEndpoint ?? undefined,
      discoveryEndpoint: `${client.issuer}${DISCOVERY_PATH}`,
      pkce: true,
      scopes: OIDC_SCOPES,
      mapping: CLAIM_MAPPING,
    }),
  };
}

/**
 * Writes a newly paired provider.
 *
 * @param adapter - better-auth's adapter.
 * @param row - The row, from `pairedProviderRow`.
 */
export async function createPairedProvider(adapter: Adapter, row: PairedProviderRow): Promise<void> {
  await adapter.create({ model: SSO_PROVIDER_MODEL, data: { ...row } });
}

/**
 * Makes the environment's provider row match `pinned`: written or updated when set, deleted when not.
 * No network call: the row has no endpoints, and `@better-auth/sso` discovers them at sign-in. The account
 * links under its id go when it is removed or moves to another issuer. With no row yet they stay: an app
 * moving over brings links under the id.
 *
 * @param adapter - better-auth's adapter.
 * @param providerId - The id the environment's provider is kept under.
 * @param pinned - The environment's provider, or null for none.
 * @throws An `Error` when another row already has the id, which only a broken migration leaves.
 */
export async function syncPinnedProvider(
  adapter: Adapter,
  providerId: string,
  pinned: PinnedProvider | null,
): Promise<void> {
  const where = [{ field: 'providerId', value: providerId }];
  const existing = await adapter.findOne<Record<string, unknown>>({ model: SSO_PROVIDER_MODEL, where });
  const isOurs = existing === null || existing.source === ProviderSource.Env;
  if (isOurs === false) {
    throw new Error(
      `[oidc-pairing] the ssoProvider row "${providerId}" is not the environment's provider. ` +
        'Give it another providerId: that id is kept for the provider set in the environment.',
    );
  }
  if (pinned === null) {
    if (existing !== null) {
      await deleteProvider(adapter, providerId);
    }
    return;
  }
  const data = {
    issuer: pinned.issuer,
    domain: new URL(pinned.issuer).hostname,
    name: pinned.name,
    source: ProviderSource.Env,
    registrationAccessToken: null,
    registrationClientUri: null,
    oidcConfig: JSON.stringify({
      issuer: pinned.issuer,
      clientId: pinned.clientId,
      clientSecret: pinned.clientSecret,
      tokenEndpointAuthentication: pinned.clientAuth,
      discoveryEndpoint: `${pinned.issuer}${DISCOVERY_PATH}`,
      pkce: true,
      scopes: OIDC_SCOPES,
      mapping: CLAIM_MAPPING,
    }),
  };
  if (existing === null) {
    await adapter.create({ model: SSO_PROVIDER_MODEL, data: { providerId, ...data } });
    return;
  }
  const hasMoved = trimTrailingSlashes(String(existing.issuer)) !== trimTrailingSlashes(pinned.issuer);
  if (hasMoved) {
    await deleteAccountLinks(adapter, providerId);
  }
  await adapter.update({ model: SSO_PROVIDER_MODEL, where, update: data });
}

/**
 * Forgets a provider and the account links under its id. The links go first, so a failure leaves a row to
 * try again with.
 *
 * @param adapter - better-auth's adapter.
 * @param providerId - The provider's id.
 */
export async function deleteProvider(adapter: Adapter, providerId: string): Promise<void> {
  await deleteAccountLinks(adapter, providerId);
  await adapter.delete({ model: SSO_PROVIDER_MODEL, where: [{ field: 'providerId', value: providerId }] });
}

/**
 * Builds the package's view of a stored row.
 *
 * @param row - The row, checked against the schema.
 * @returns The provider.
 */
function toStoredProvider(row: z.infer<typeof storedRowSchema>): StoredProvider {
  return {
    id: row.id,
    providerId: row.providerId,
    issuer: row.issuer,
    name: row.name ?? row.providerId,
    source: row.source,
    origins: originsOf(row.issuer, row.oidcConfig ?? null),
    registrationAccessToken: row.registrationAccessToken ?? null,
    registrationClientUri: row.registrationClientUri ?? null,
  };
}

/**
 * Lists the origins a sign-in through a provider fetches from: its issuer and every stored endpoint.
 *
 * @param issuer - The provider's issuer.
 * @param oidcConfig - The stored `oidcConfig` JSON, or null.
 * @returns Each origin once.
 */
function originsOf(issuer: string, oidcConfig: string | null): string[] {
  const endpoints = storedEndpointsSchema.safeParse(oidcConfig === null ? {} : safeJson(oidcConfig));
  const urls = [issuer, ...(endpoints.success ? Object.values(endpoints.data) : [])];
  const origins = urls.flatMap((url) => {
    try {
      return [new URL(url).origin];
    } catch {
      return [];
    }
  });
  return [...new Set(origins)];
}

/**
 * Parses JSON that may not be.
 *
 * @param text - The text.
 * @returns The value, or null when the text is not JSON.
 */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
