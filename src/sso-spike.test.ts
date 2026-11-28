import { sso } from '@better-auth/sso';
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { bearer } from 'better-auth/plugins';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeOidc, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, startFakeOidc } from './test-support/fake-oidc.ts';

// Spike for plan step 1 (D1): can @better-auth/sso carry a pairing with no rebuild of the auth
// instance? Each test records one fact the plugin design depends on. The provider runs on
// 127.0.0.1, which better-auth treats as a private host, as it would a heautou on a LAN.

const APP = 'http://app.test';
const PROVIDER_ID = 'oidc';
const SECRET = 'spike-secret-that-is-at-least-32-characters-long';

let oidc: FakeOidc;

beforeEach(async () => {
  oidc = await startFakeOidc();
});

afterEach(async () => {
  await oidc.close();
});

interface SpikeOptions {
  baseURL?: BetterAuthOptions['baseURL'];
  trustedOrigins?: BetterAuthOptions['trustedOrigins'];
  trustedProviders?: string[];
  trustEmailVerified?: boolean;
  plugins?: BetterAuthPlugin[];
}

function makeAuth(opts: SpikeOptions = {}) {
  return betterAuth({
    secret: SECRET,
    baseURL: 'baseURL' in opts ? opts.baseURL : APP,
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], ssoProvider: [] }),
    trustedOrigins: opts.trustedOrigins,
    account: {
      accountLinking: { requireLocalEmailVerified: false, trustedProviders: opts.trustedProviders ?? [] },
    },
    logger: { disabled: true },
    plugins: [
      bearer(),
      ...(opts.plugins ?? []),
      sso({
        // The plugin's own /sso/register is off: a pairing is the only way a provider gets in.
        providersLimit: 0,
        trustEmailVerified: opts.trustEmailVerified ?? false,
      }),
    ],
  });
}
type SpikeAuth = ReturnType<typeof makeAuth>;

/** An instance trusting the fake issuer from boot, the way the plugin must: in its options and in the live list. */
async function trustedAuth(opts: SpikeOptions = {}): Promise<SpikeAuth> {
  const issuer = oidc.issuer;
  const trusting = {
    id: 'spike-pairing',
    init: () => ({ options: { trustedOrigins: async () => [issuer] } }),
  } satisfies BetterAuthPlugin;
  const auth = makeAuth({ ...opts, plugins: [trusting] });
  (await auth.$context).trustedOrigins.push(issuer);
  return auth;
}

/** What a pairing would write: the provider row, through the adapter, with no session and no userId. */
async function writeProviderRow(auth: SpikeAuth): Promise<void> {
  const ctx = await auth.$context;
  await ctx.adapter.create({
    model: 'ssoProvider',
    data: {
      providerId: PROVIDER_ID,
      issuer: oidc.issuer,
      domain: new URL(oidc.issuer).hostname,
      oidcConfig: JSON.stringify({
        issuer: oidc.issuer,
        clientId: OIDC_CLIENT_ID,
        clientSecret: OIDC_CLIENT_SECRET,
        authorizationEndpoint: `${oidc.issuer}/authorize`,
        tokenEndpoint: `${oidc.issuer}/token`,
        tokenEndpointAuthentication: 'client_secret_basic',
        jwksEndpoint: `${oidc.issuer}/jwks`,
        userInfoEndpoint: `${oidc.issuer}/userinfo`,
        discoveryEndpoint: `${oidc.issuer}/.well-known/openid-configuration`,
        pkce: true,
        scopes: ['openid', 'email', 'profile'],
      }),
    },
  });
}

function cookieHeader(setCookies: string[]): string {
  return setCookies.map((cookie) => cookie.split(';')[0]).join('; ');
}

interface SignInResult {
  /** Where the callback sent the browser. */
  location: URL;
  /** The session cookie header, when one was set. */
  cookie: string;
}

/** Plays the browser through a whole sign-in: start, the provider's authorize step, the callback. */
async function signIn(auth: SpikeAuth, headers: Headers = new Headers()): Promise<SignInResult> {
  const started = await auth.api.signInSSO({
    body: { providerId: PROVIDER_ID, callbackURL: `${APP}/done`, errorCallbackURL: `${APP}/login` },
    headers,
    returnHeaders: true,
  });
  const stateCookies = started.headers.getSetCookie();
  const authorized = await fetch(started.response.url, { redirect: 'manual' });
  const callbackUrl = authorized.headers.get('location') ?? '';
  const callback = await auth.handler(new Request(callbackUrl, { headers: { cookie: cookieHeader(stateCookies) } }));
  return {
    location: new URL(callback.headers.get('location') ?? '', APP),
    cookie: cookieHeader(callback.headers.getSetCookie()),
  };
}

async function sessionUser(auth: SpikeAuth, cookie: string) {
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  return session?.user ?? null;
}

describe('trusting a private-host issuer', () => {
  // Found here: `auth.api` calls check against the trusted origins built when the instance was
  // created, while every `auth.handler` request rebuilds them from the options (auth/base.mjs).
  // The sign-in start goes through `auth.api` and the callback through the handler, so a pairing
  // has to reach both.

  it('refuses a loopback issuer nothing trusts, at the start of sign-in', async () => {
    const auth = makeAuth();
    await writeProviderRow(auth);
    await expect(signIn(auth)).rejects.toThrow('not publicly routable');
  });

  it('passes the start but fails the callback when the origin is only added to the live context', async () => {
    const auth = makeAuth();
    (await auth.$context).trustedOrigins.push(oidc.issuer);
    await writeProviderRow(auth);
    const { location } = await signIn(auth);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('discovery_failed');
  });

  it('fails the start when the origin only comes from a trustedOrigins function (static baseURL)', async () => {
    const paired: string[] = [];
    const auth = makeAuth({ trustedOrigins: async () => paired });
    await auth.$context;
    paired.push(oidc.issuer);
    await writeProviderRow(auth);
    await expect(signIn(auth)).rejects.toThrow('not publicly routable');
  });

  it('signs in with no rebuild when a plugin supplies the function and adds to the live context', async () => {
    const paired: string[] = [];
    // The shape the real plugin takes: its init contributes a trustedOrigins function, which
    // better-auth merges with the app's own, and a pairing also adds the origin to the live list.
    const pairingPlugin = {
      id: 'spike-pairing',
      init: () => ({ options: { trustedOrigins: async () => paired } }),
    } satisfies BetterAuthPlugin;
    const auth = makeAuth({ plugins: [pairingPlugin] });
    const ctx = await auth.$context;
    paired.push(oidc.issuer);
    ctx.trustedOrigins.push(oidc.issuer);
    await writeProviderRow(auth);
    const { location, cookie } = await signIn(auth);
    expect(location.toString()).toBe(`${APP}/done`);
    expect(await sessionUser(auth, cookie)).toMatchObject({ email: 'owner@example.com' });
  });

  it("leaves a plugin's trustedOrigins out of the auth.api list even at boot", async () => {
    const issuer = oidc.issuer;
    const trusting = {
      id: 'spike-pairing',
      init: () => ({ options: { trustedOrigins: async () => [issuer] } }),
    } satisfies BetterAuthPlugin;
    const auth = makeAuth({ plugins: [trusting] });
    await writeProviderRow(auth);
    // better-auth builds the context's list before plugins' init runs (context/create-context.mjs).
    expect((await auth.$context).trustedOrigins).not.toContain(issuer);
    await expect(signIn(auth)).rejects.toThrow('not publicly routable');
  });

  it('reads a trustedOrigins function per request everywhere with a dynamic baseURL', async () => {
    const paired: string[] = [];
    const auth = makeAuth({
      baseURL: { allowedHosts: ['app.test'], protocol: 'http' },
      trustedOrigins: async () => paired,
    });
    await auth.$context;
    paired.push(oidc.issuer);
    await writeProviderRow(auth);
    const { location } = await signIn(auth, new Headers({ host: 'app.test' }));
    expect(location.toString()).toBe(`${APP}/done`);
  });
});

describe('accounts', () => {
  async function existingUser(auth: SpikeAuth) {
    await writeProviderRow(auth);
    const ctx = await auth.$context;
    return ctx.adapter.create<{ id: string }>({
      model: 'user',
      data: {
        email: 'owner@example.com',
        name: 'Owner',
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }

  it('ignores accountLinking.trustedProviders: the sso plugin passes trustProviderByName: false', async () => {
    const auth = await trustedAuth({ trustedProviders: [PROVIDER_ID] });
    await existingUser(auth);
    const { location } = await signIn(auth);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('account not linked');
  });

  it('links on the provider verified flag alone with trustEmailVerified', async () => {
    const auth = await trustedAuth({ trustEmailVerified: true });
    const user = await existingUser(auth);
    const { cookie } = await signIn(auth);
    expect(await sessionUser(auth, cookie)).toMatchObject({ id: user.id });
  });

  it('refuses to link with neither', async () => {
    const auth = await trustedAuth();
    await existingUser(auth);
    const { location } = await signIn(auth);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBe('account not linked');
  });

  it("gives a new user the provider's email_verified only with trustEmailVerified", async () => {
    for (const trustEmailVerified of [true, false]) {
      const auth = await trustedAuth({ trustEmailVerified });
      await writeProviderRow(auth);
      const { cookie } = await signIn(auth);
      expect(await sessionUser(auth, cookie)).toMatchObject({ emailVerified: trustEmailVerified });
    }
  });
});

describe('the plugin endpoints a pairing must not be bypassed through', () => {
  async function signedIn(auth: SpikeAuth): Promise<Headers> {
    const ctx = await auth.$context;
    const user = await ctx.adapter.create<{ id: string }>({
      model: 'user',
      data: {
        email: 'someone@example.com',
        name: 'Someone',
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const session = await ctx.internalAdapter.createSession(user.id);
    return new Headers({ authorization: `Bearer ${session.token}` });
  }

  async function storedRow(auth: SpikeAuth) {
    const ctx = await auth.$context;
    return ctx.adapter.findOne<Record<string, unknown>>({
      model: 'ssoProvider',
      where: [{ field: 'providerId', value: PROVIDER_ID }],
    });
  }

  it('refuses /sso/register with providersLimit 0, even signed in', async () => {
    const auth = makeAuth();
    const headers = await signedIn(auth);
    await expect(
      auth.api.registerSSOProvider({
        body: {
          providerId: 'other',
          issuer: 'https://id.example.com',
          domain: 'example.com',
          oidcConfig: { clientId: 'x', clientSecret: 'y', skipDiscovery: true },
        },
        headers,
      }),
    ).rejects.toThrow();
    expect(await (await auth.$context).adapter.count({ model: 'ssoProvider' })).toBe(0);
  });

  it('will not update, delete or list a row with no userId for a signed-in user', async () => {
    const auth = makeAuth();
    await writeProviderRow(auth);
    const headers = await signedIn(auth);
    const before = await storedRow(auth);
    await expect(
      auth.api.updateSSOProvider({ body: { providerId: PROVIDER_ID, domain: 'evil.example.com' }, headers }),
    ).rejects.toThrow();
    await expect(auth.api.deleteSSOProvider({ body: { providerId: PROVIDER_ID }, headers })).rejects.toThrow();
    const listed = await auth.api.listSSOProviders({ headers });
    expect(listed.providers).toEqual([]);
    expect(await storedRow(auth)).toEqual(before);
  });
});
