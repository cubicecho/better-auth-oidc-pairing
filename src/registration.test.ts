import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PairingError, PairingFailure } from './errors.ts';
import {
  ClientAuthMethod,
  DeleteOutcome,
  deleteClient,
  discover,
  type RegisteredClient,
  registerClient,
  updateClientRedirect,
} from './registration.ts';
import { parseSetupUrl } from './setup-url.ts';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  type FakeProvider,
  REGISTRATION_TOKEN,
  SETUP_TOKEN,
  startFakeProvider,
} from './test-support/fake-provider.ts';

const CLIENT = { clientName: 'test-app', redirectUri: 'https://app.example.com/api/auth/sso/callback/oidc' };

let provider: FakeProvider;

beforeEach(async () => {
  provider = await startFakeProvider();
});

afterEach(async () => {
  await provider.close();
});

function setup(token = SETUP_TOKEN) {
  return parseSetupUrl(`${provider.issuer}/#setup=${token}&name=heautou`);
}

async function reason(promise: Promise<unknown>): Promise<PairingFailure | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof PairingError ? error.reason : undefined;
  }
  return undefined;
}

describe('discover', () => {
  it("answers the issuer's endpoints", async () => {
    await expect(discover(provider.issuer)).resolves.toEqual({
      issuer: provider.issuer,
      registrationEndpoint: `${provider.issuer}/register`,
      authorizationEndpoint: `${provider.issuer}/authorize`,
      tokenEndpoint: `${provider.issuer}/token`,
      jwksUri: `${provider.issuer}/jwks`,
      userinfoEndpoint: `${provider.issuer}/userinfo`,
      document: expect.objectContaining({ issuer: provider.issuer, token_endpoint: `${provider.issuer}/token` }),
    });
  });

  it('refuses a provider with no registration endpoint', async () => {
    provider.canRegister = false;
    expect(await reason(discover(provider.issuer))).toBe(PairingFailure.NoRegistration);
  });

  it('keeps the issuer as the document spells it, however it was asked for', async () => {
    provider.claimedIssuer = `${provider.issuer}/`;
    expect((await discover(provider.issuer)).issuer).toBe(`${provider.issuer}/`);
    expect((await discover(`${provider.issuer}/`)).issuer).toBe(`${provider.issuer}/`);
    provider.claimedIssuer = provider.issuer;
    expect((await discover(`${provider.issuer}/`)).issuer).toBe(provider.issuer);
  });

  it.each(['registration_endpoint', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'])(
    'refuses a %s that is not a URL',
    async (field) => {
      for (const value of ['nonsense', '/relative', 'http://']) {
        provider.discoveryOverrides = { [field]: value };
        expect(await reason(discover(provider.issuer))).toBe(PairingFailure.NotAProvider);
      }
    },
  );

  it('calls an unreachable issuer not a provider', async () => {
    const { issuer } = provider;
    await provider.close();
    expect(await reason(discover(issuer, { providerTimeoutMs: 1000 }))).toBe(PairingFailure.NotAProvider);
  });
});

describe('registerClient', () => {
  it('registers the app with its one redirect URI, on the setup token', async () => {
    const { client } = await registerClient(setup(), CLIENT);
    expect(client).toEqual({
      issuer: provider.issuer,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      clientAuth: ClientAuthMethod.Basic,
      registrationAccessToken: REGISTRATION_TOKEN,
      registrationClientUri: `${provider.issuer}/register/${CLIENT_ID}`,
    });
    expect(provider.registrations).toEqual([
      {
        authorization: `Bearer ${SETUP_TOKEN}`,
        body: expect.objectContaining({ client_name: 'test-app', redirect_uris: [CLIENT.redirectUri] }),
      },
    ]);
  });

  it('keeps the auth method the provider registered, not the one asked for', async () => {
    provider.answer = 'createdPost';
    const { client } = await registerClient(setup(), CLIENT);
    expect(client.clientAuth).toBe(ClientAuthMethod.Post);
  });

  it('sends the token nowhere when discovery names another issuer', async () => {
    provider.claimedIssuer = 'https://evil.example.com';
    expect(await reason(registerClient(setup(), CLIENT))).toBe(PairingFailure.NotAProvider);
    expect(provider.registrations).toEqual([]);
  });

  it('gives the client the issuer the document names', async () => {
    provider.claimedIssuer = `${provider.issuer}/`;
    expect((await registerClient(setup(), CLIENT)).client.issuer).toBe(`${provider.issuer}/`);
  });

  it('says a spent setup URL has expired', async () => {
    expect(await reason(registerClient(setup('iat-spent'), CLIENT))).toBe(PairingFailure.Expired);
  });

  it("passes the provider's reason on when it refuses", async () => {
    provider.answer = 'badRedirect';
    await expect(registerClient(setup(), CLIENT)).rejects.toThrow('redirect_uris must be https');
  });

  it('tells a rate limit, a missing client id and an odd status apart', async () => {
    provider.answer = 'rateLimited';
    expect(await reason(registerClient(setup(), CLIENT))).toBe(PairingFailure.RateLimited);
    provider.answer = 'noClientId';
    expect(await reason(registerClient(setup(), CLIENT))).toBe(PairingFailure.NotAProvider);
    provider.answer = 'teapot';
    expect(await reason(registerClient(setup(), CLIENT))).toBe(PairingFailure.NotAProvider);
  });

  it('never puts the setup token in an error', async () => {
    const error = await registerClient(setup('iat-spent'), CLIENT).catch((caught: unknown) => caught);
    expect(String(error instanceof Error ? error.message : error)).not.toContain('iat-spent');
  });
});

describe('deleteClient', () => {
  const registration = () => ({
    registrationAccessToken: REGISTRATION_TOKEN,
    registrationClientUri: `${provider.issuer}/register/${CLIENT_ID}`,
  });

  it('deletes the client on its registration access token', async () => {
    expect(await deleteClient(registration())).toBe(DeleteOutcome.Removed);
    expect(provider.deletions).toEqual([`Bearer ${REGISTRATION_TOKEN}`]);
  });

  it('counts a 401 or a 404 as gone already', async () => {
    provider.deleteStatus = 404;
    expect(await deleteClient(registration())).toBe(DeleteOutcome.AlreadyGone);
    provider.deleteStatus = 401;
    expect(await deleteClient(registration())).toBe(DeleteOutcome.AlreadyGone);
  });

  it('reports a refusal or an unreachable provider without throwing', async () => {
    provider.deleteStatus = 500;
    expect(await deleteClient(registration())).toBe(DeleteOutcome.Refused);
    const gone = registration();
    await provider.close();
    expect(await deleteClient(gone, { providerTimeoutMs: 1000 })).toBe(DeleteOutcome.Unreachable);
  });

  it('calls nothing for a pairing the provider offers no management of', async () => {
    expect(await deleteClient({ registrationAccessToken: null, registrationClientUri: null })).toBe(
      DeleteOutcome.NotManaged,
    );
    expect(provider.deletions).toEqual([]);
  });
});

describe('updateClientRedirect', () => {
  const NEW_REDIRECT = 'https://app.example.com/api/auth/sso/callback/heautou';
  const client = (): RegisteredClient => ({
    issuer: provider.issuer,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    clientAuth: ClientAuthMethod.Basic,
    registrationAccessToken: REGISTRATION_TOKEN,
    registrationClientUri: `${provider.issuer}/register/${CLIENT_ID}`,
  });

  it('writes the metadata back with only the redirect URI changed, and keeps a rotated token', async () => {
    const updated = await updateClientRedirect(client(), NEW_REDIRECT);
    expect(provider.redirectUris).toEqual([NEW_REDIRECT]);
    expect(provider.updates).toEqual([
      {
        client_id: CLIENT_ID,
        client_name: 'test-app',
        redirect_uris: [NEW_REDIRECT],
        token_endpoint_auth_method: 'client_secret_basic',
        grant_types: ['authorization_code'],
        response_types: ['code'],
      },
    ]);
    expect(updated).toEqual({ ...client(), registrationAccessToken: 'rat-2' });
  });

  it('derives the new redirect URI from the ones the client has, when given a function', async () => {
    await updateClientRedirect(client(), ([old]) =>
      (old ?? '').replace('/api/auth/callback/oidc', '/api/auth/sso/callback/x'),
    );
    expect(provider.redirectUris).toEqual(['https://app.example.com/api/auth/sso/callback/x']);
  });

  it('says a client URI that is not a URL could not be reached', async () => {
    const client = { ...(await registerClient(setup(), CLIENT)).client, registrationClientUri: 'nonsense' };
    expect(await reason(updateClientRedirect(client, 'https://app.example.com/new'))).toBe(PairingFailure.NotAProvider);
  });

  it('says a pairing the provider no longer knows has to be paired again', async () => {
    const stale = { ...client(), registrationAccessToken: 'rat-old' };
    expect(await reason(updateClientRedirect(stale, NEW_REDIRECT))).toBe(PairingFailure.Expired);
  });

  it('passes a refused update on, and refuses a pairing with nothing to update it with', async () => {
    provider.updateStatus = 400;
    expect(await reason(updateClientRedirect(client(), NEW_REDIRECT))).toBe(PairingFailure.Refused);
    const unmanaged = { ...client(), registrationAccessToken: null, registrationClientUri: null };
    expect(await reason(updateClientRedirect(unmanaged, NEW_REDIRECT))).toBe(PairingFailure.NotManaged);
  });
});
