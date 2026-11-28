import { applyBetterAuthGraphQL, betterAuthGraphQL } from '@cubicecho/graphql-better-auth';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { buildSchema, type GraphQLSchema, graphql, printSchema } from 'graphql';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OidcPairingErrorCode, oidcPairingPlugins } from './plugin.ts';
import { type FakeOidc, startFakeOidc } from './test-support/fake-oidc.ts';

// What an app sees through @cubicecho/graphql-better-auth: typed fields for the endpoints, the
// browser's start route left to HTTP, and refusals with their codes.

const APP = 'http://app.test';
const OPERATIONS = [
  'listOidcProviders',
  'pairOidcProvider',
  'unpairOidcProvider',
  'verifyOidcSignIn',
  'startOidcSignIn',
];

let oidc: FakeOidc;
let allowed: boolean;
let schema: GraphQLSchema;

beforeEach(async () => {
  oidc = await startFakeOidc();
  allowed = true;
  const auth = betterAuth({
    secret: 'graphql-test-secret-that-is-at-least-32-characters',
    baseURL: APP,
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], ssoProvider: [] }),
    logger: { disabled: true },
    plugins: [
      ...oidcPairingPlugins({
        clientName: 'test-app',
        canPair: () => allowed,
        signedInURL: `${APP}/auth/sso`,
        errorURL: `${APP}/login`,
      }),
    ],
  });
  await auth.$context;
  const built = betterAuthGraphQL<{ headers: Headers }>(auth, { headers: (ctx) => ctx.headers, include: OPERATIONS });
  schema = applyBetterAuthGraphQL(buildSchema('type Query { ok: Boolean }'), built);
});

afterEach(async () => {
  await oidc.close();
});

function run(source: string, variableValues: Record<string, unknown> = {}) {
  return graphql({ schema, source, variableValues, contextValue: { headers: new Headers() } });
}

describe('the GraphQL view', () => {
  it('types every field, and leaves the browser start route to HTTP', () => {
    const fields = {
      ...(schema.getQueryType()?.getFields() ?? {}),
      ...(schema.getMutationType()?.getFields() ?? {}),
    };
    const served = OPERATIONS.filter((name) => name in fields);
    expect(served.sort()).toEqual(['listOidcProviders', 'pairOidcProvider', 'unpairOidcProvider', 'verifyOidcSignIn']);
    const untyped = served.filter((name) => String(fields[name]?.type).includes('JSON'));
    expect(untyped).toEqual([]);
    expect(printSchema(schema)).toContain('canPair: Boolean!');
  });

  it('pairs, lists and unpairs', async () => {
    const paired = await run('mutation ($url: String!) { pairOidcProvider(setupUrl: $url) { providerId source } }', {
      url: oidc.setupUrl(),
    });
    expect(paired).toEqual({ data: { pairOidcProvider: { providerId: 'heautou', source: 'paired' } } });

    const listed = await run('{ listOidcProviders { canPair providers { providerId name issuer } } }');
    expect(listed.data).toEqual({
      listOidcProviders: {
        canPair: true,
        providers: [{ providerId: 'heautou', name: 'heautou', issuer: oidc.issuer }],
      },
    });

    const unpaired = await run('mutation { unpairOidcProvider(providerId: "heautou") { deletedAtProvider } }');
    expect(unpaired.data).toEqual({ unpairOidcProvider: { deletedAtProvider: 'REMOVED' } });
  });

  it('answers a refusal with its HTTP code and the plugin code', async () => {
    allowed = false;
    const refused = await run('mutation ($url: String!) { pairOidcProvider(setupUrl: $url) { providerId } }', {
      url: oidc.setupUrl(),
    });
    expect(refused.errors?.[0]?.extensions).toMatchObject({
      code: 'FORBIDDEN',
      authCode: OidcPairingErrorCode.NotAllowed,
    });
  });
});
