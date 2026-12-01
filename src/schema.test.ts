import { DatabaseSync } from 'node:sqlite';
import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { getAuthTables } from 'better-auth/db';
import { getMigrations } from 'better-auth/db/migration';
import { bearer } from 'better-auth/plugins';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type OidcPairingOptions, oidcPairingPlugins } from './plugin.ts';
import { ClientAuthMethod } from './registration.ts';
import { type FakeOidc, startFakeOidc } from './test-support/fake-oidc.ts';

// The memory adapter keeps no constraints, so these run on the tables better-auth generates.

let oidc: FakeOidc;

beforeEach(async () => {
  oidc = await startFakeOidc();
});

afterEach(async () => {
  await oidc.close();
});

async function makeAuth(
  options: Partial<OidcPairingOptions> = {},
  ssoOptions: Parameters<typeof oidcPairingPlugins>[1] = {},
) {
  const config = {
    secret: 'schema-test-secret-that-is-at-least-32-characters',
    baseURL: 'http://app.test',
    database: new DatabaseSync(':memory:'),
    logger: { disabled: true },
    plugins: [
      bearer(),
      ...oidcPairingPlugins(
        { clientName: 'test-app', canPair: () => true, signedInURL: '/auth/sso', errorURL: '/login', ...options },
        ssoOptions,
      ),
    ],
  } satisfies BetterAuthOptions;
  await (await getMigrations(config)).runMigrations();
  return betterAuth(config);
}

describe('on a generated schema', () => {
  it('pairs, though a pairing has no owner', async () => {
    const auth = await makeAuth();
    await auth.api.pairOidcProvider({ body: { setupUrl: oidc.setupUrl() } });
    const { providers } = await auth.api.listOidcProviders({});
    expect(providers).toEqual([expect.objectContaining({ providerId: 'heautou' })]);
  });

  it("keeps the environment's provider", async () => {
    const auth = await makeAuth({
      pinned: {
        issuer: oidc.issuer,
        clientId: 'id',
        clientSecret: 'secret',
        clientAuth: ClientAuthMethod.Basic,
        name: 'Company SSO',
      },
    });
    const { providers } = await auth.api.listOidcProviders({});
    expect(providers).toEqual([expect.objectContaining({ providerId: 'oidc' })]);
  });

  it("changes nothing else about the owner's column", () => {
    const plugins = oidcPairingPlugins(
      { clientName: 'test-app', canPair: () => true, signedInURL: '/auth/sso', errorURL: '/login' },
      { fields: { userId: 'owner_id' } },
    );
    const { userId } = getAuthTables({ plugins: [...plugins] }).ssoProvider?.fields ?? {};
    expect(userId).toMatchObject({
      type: 'string',
      required: false,
      fieldName: 'owner_id',
      references: { model: 'user', field: 'id' },
    });
  });
});
