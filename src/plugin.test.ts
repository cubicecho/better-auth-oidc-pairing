import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { bearer } from 'better-auth/plugins';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PairingFailure } from './errors.ts';
import { HandOff } from './hand-off.ts';
import { OidcPairingErrorCode, type OidcPairingOptions, oidcPairingPlugins } from './plugin.ts';
import type { PinnedProvider } from './providers.ts';
import { ClientAuthMethod, DeleteOutcome } from './registration.ts';
import {
  type FakeOidc,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_REGISTRATION_TOKEN,
  OIDC_SETUP_TOKEN,
  startFakeOidc,
} from './test-support/fake-oidc.ts';

const APP = 'http://app.test';
const SECRET = 'plugin-test-secret-that-is-at-least-32-characters';

type Db = Record<string, Record<string, unknown>[]>;

let oidc: FakeOidc;
let allowed: boolean;

beforeEach(async () => {
  oidc = await startFakeOidc();
  allowed = true;
});

afterEach(async () => {
  await oidc.close();
});

function emptyDb(): Db {
  return { user: [], session: [], account: [], verification: [], ssoProvider: [] };
}

interface TestAuthOptions {
  db?: Db;
  pinned?: PinnedProvider | null;
  settings?: OidcPairingOptions['settings'];
  canPair?: OidcPairingOptions['canPair'];
  handOff?: HandOff;
  /** Whether better-auth keeps the session in a cookie of its own. */
  cookieCache?: boolean;
  /** A per-request base URL, as an app with no fixed address has. */
  dynamicBaseURL?: boolean;
  clientMetadata?: OidcPairingOptions['clientMetadata'];
  afterPair?: OidcPairingOptions['afterPair'];
  afterUnpair?: OidcPairingOptions['afterUnpair'];
  socialProviders?: BetterAuthOptions['socialProviders'];
}

function makeAuth(opts: TestAuthOptions = {}) {
  return betterAuth({
    secret: SECRET,
    baseURL: opts.dynamicBaseURL ? { allowedHosts: ['*'], protocol: 'auto', fallback: APP } : APP,
    database: memoryAdapter(opts.db ?? emptyDb()),
    logger: { disabled: true },
    socialProviders: opts.socialProviders ?? {},
    session: { cookieCache: { enabled: opts.cookieCache === true } },
    // As s3-artifacts-mcp does with no APP_URL: the address comes from the forwarded headers it sets itself.
    advanced: { trustedProxyHeaders: opts.dynamicBaseURL === true },
    plugins: [
      bearer(),
      ...oidcPairingPlugins({
        clientName: 'test-app',
        canPair: opts.canPair ?? (() => allowed),
        pinned: opts.pinned,
        settings: opts.settings,
        signedInURL: '/auth/sso',
        errorURL: '/login',
        handOff: opts.handOff,
        clientMetadata: opts.clientMetadata,
        afterPair: opts.afterPair,
        afterUnpair: opts.afterUnpair,
      }),
    ],
  });
}
type TestAuth = ReturnType<typeof makeAuth>;

function pinnedAt(provider: FakeOidc, name = 'Company SSO'): PinnedProvider {
  return {
    issuer: provider.issuer,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
    clientAuth: ClientAuthMethod.Basic,
    name,
  };
}

function pair(auth: TestAuth, setupUrl: string = oidc.setupUrl()) {
  return auth.api.pairOidcProvider({ body: { setupUrl } });
}

async function list(auth: TestAuth) {
  return auth.api.listOidcProviders({});
}

function cookieHeader(setCookies: string[]): string {
  return setCookies.map((cookie) => cookie.split(';')[0]).join('; ');
}

interface BrowserSignIn {
  /** Where the callback sent the browser. */
  location: URL;
  /** The cookies the callback set, by name. */
  cookies: string[];
  callback: Response;
}

/** Plays the browser through a sign-in: the start route, the provider's authorize step, the callback. */
async function browserSignIn(auth: TestAuth, providerId: string): Promise<BrowserSignIn> {
  const start = await auth.handler(new Request(`${APP}/api/auth/oidc-pairing/sign-in/${providerId}`));
  const startLocation = start.headers.get('location') ?? '';
  const isAtProvider = startLocation.startsWith('http://127.0.0.1');
  if (isAtProvider === false) {
    return { location: new URL(startLocation), cookies: [], callback: start };
  }
  const authorized = await fetch(startLocation, { redirect: 'manual' });
  const callback = await auth.handler(
    new Request(authorized.headers.get('location') ?? '', {
      headers: { cookie: cookieHeader(start.headers.getSetCookie()) },
    }),
  );
  const cookies = callback.headers.getSetCookie().map((cookie) => cookie.slice(0, cookie.indexOf('=')));
  return { location: new URL(callback.headers.get('location') ?? ''), cookies, callback };
}

/** Signs in through a provider and spends the token, answering the user's address or where it ended. */
async function signIn(auth: TestAuth, providerId: string): Promise<string> {
  const { location } = await browserSignIn(auth, providerId);
  const token = location.searchParams.get('token');
  if (location.pathname !== '/auth/sso' || token === null) {
    return location.toString();
  }
  const verified = await auth.api.verifyOidcSignIn({ body: { token } });
  const session = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${verified.token}` }) });
  return session?.user.email ?? 'no session';
}

async function signedInHeaders(auth: TestAuth, email = 'someone@example.com'): Promise<Headers> {
  const ctx = await auth.$context;
  const now = new Date();
  const user = await ctx.adapter.create<{ id: string }>({
    model: 'user',
    data: { email, name: email, emailVerified: false, createdAt: now, updatedAt: now },
  });
  const session = await ctx.internalAdapter.createSession(user.id);
  return new Headers({ authorization: `Bearer ${session.token}` });
}

/** Where the one stored provider's discovery document is fetched from. */
function discoveryEndpointOf(db: Db): unknown {
  return JSON.parse(String(db.ssoProvider?.[0]?.oidcConfig)).discoveryEndpoint;
}

function refusal(code: string) {
  return expect.objectContaining({ body: expect.objectContaining({ code }) });
}

describe('pairing', () => {
  it('pairs from a setup URL and signs in through it, with no rebuild', async () => {
    const auth = makeAuth();
    await expect(pair(auth)).resolves.toEqual({
      providerId: 'heautou',
      name: 'heautou',
      source: 'paired',
      issuer: oidc.issuer,
    });
    expect(oidc.registeredRedirects).toEqual([`${APP}/api/auth/sso/callback/heautou`]);
    expect(await signIn(auth, 'heautou')).toBe('owner@example.com');
  });

  it('signs in through an issuer that ends in a slash, and pairs it once', async () => {
    const slashed = await startFakeOidc('/');
    try {
      const db = emptyDb();
      const auth = makeAuth({ db });
      await expect(pair(auth, slashed.setupUrl())).resolves.toMatchObject({ issuer: slashed.issuer });
      expect(await signIn(auth, 'heautou')).toBe('owner@example.com');
      expect(discoveryEndpointOf(db)).toBe(`${slashed.issuer}.well-known/openid-configuration`);
      await expect(pair(auth, slashed.setupUrl().replace('/#', '#'))).rejects.toEqual(
        refusal(OidcPairingErrorCode.AlreadyPaired),
      );
      await auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } });
      await pair(auth, slashed.setupUrl().replace('/#', '#'));
      expect(await signIn(auth, 'heautou')).toBe('owner@example.com');
    } finally {
      await slashed.close();
    }
  });

  it('lists providers, with issuers only for a caller who may pair', async () => {
    const auth = makeAuth();
    await pair(auth);
    expect(await list(auth)).toEqual({
      canPair: true,
      providers: [{ providerId: 'heautou', name: 'heautou', source: 'paired', issuer: oidc.issuer }],
    });
    allowed = false;
    expect(await list(auth)).toEqual({
      canPair: false,
      providers: [{ providerId: 'heautou', name: 'heautou', source: 'paired', issuer: null }],
    });
  });

  it('asks canPair about the signed-in user, and refuses before calling the provider', async () => {
    let ownerId = '';
    const auth = makeAuth({ canPair: ({ userId }) => userId === ownerId });
    const ownerHeaders = await signedInHeaders(auth, 'owner@example.com');
    ownerId = (await auth.api.getSession({ headers: ownerHeaders }))?.user.id ?? '';
    const otherHeaders = await signedInHeaders(auth, 'other@example.com');

    await expect(
      auth.api.pairOidcProvider({ body: { setupUrl: oidc.setupUrl() }, headers: otherHeaders }),
    ).rejects.toEqual(refusal(OidcPairingErrorCode.NotAllowed));
    await expect(pair(auth)).rejects.toEqual(refusal(OidcPairingErrorCode.NotAllowed));
    expect(oidc.registrationCount).toBe(0);

    await expect(
      auth.api.pairOidcProvider({ body: { setupUrl: oidc.setupUrl() }, headers: ownerHeaders }),
    ).resolves.toMatchObject({ providerId: 'heautou' });
  });

  it.each([undefined, null, 0, '', 'yes', 1])(
    'refuses a canPair that answers %j, which is not true',
    async (answer) => {
      const auth = makeAuth({ canPair: () => answer as unknown as boolean });
      await expect(pair(auth)).rejects.toEqual(refusal(OidcPairingErrorCode.NotAllowed));
      expect((await list(auth)).canPair).toBe(false);
      expect(oidc.registrationCount).toBe(0);
    },
  );

  it('pairs an issuer once', async () => {
    const auth = makeAuth();
    await pair(auth);
    await expect(pair(auth, oidc.setupUrl('again'))).rejects.toEqual(refusal(OidcPairingErrorCode.AlreadyPaired));
    expect(oidc.registrationCount).toBe(1);
  });

  it('numbers the ids of providers that share a name, and caps how many are paired', async () => {
    const second = await startFakeOidc();
    const third = await startFakeOidc();
    try {
      const auth = makeAuth({ settings: { maxPairedProviders: 2 } });
      await expect(pair(auth)).resolves.toMatchObject({ providerId: 'heautou' });
      await expect(pair(auth, second.setupUrl())).resolves.toMatchObject({ providerId: 'heautou-2' });
      await expect(pair(auth, third.setupUrl())).rejects.toEqual(refusal(OidcPairingErrorCode.TooManyProviders));
      expect(third.registrationCount).toBe(0);
      expect(await signIn(auth, 'heautou-2')).toBe('owner@example.com');
    } finally {
      await second.close();
      await third.close();
    }
  });

  it("answers the provider's refusal with its reason, and keeps nothing", async () => {
    const auth = makeAuth();
    const spent = `${oidc.issuer}#setup=spent&name=heautou`;
    await expect(pair(auth, spent)).rejects.toEqual(refusal(PairingFailure.Expired));
    await expect(pair(auth, 'not a url')).rejects.toEqual(refusal(PairingFailure.BadUrl));
    expect((await list(auth)).providers).toEqual([]);
  });
});

describe('unpairing', () => {
  it('deletes the client at the provider, forgets the provider and stops trusting its origin', async () => {
    const auth = makeAuth();
    await pair(auth);
    expect((await auth.$context).trustedOrigins).toContain(oidc.issuer);
    await expect(auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } })).resolves.toEqual({
      providerId: 'heautou',
      deletedAtProvider: DeleteOutcome.Removed,
    });
    expect(oidc.deletions).toEqual([`Bearer ${OIDC_REGISTRATION_TOKEN}`]);
    expect((await list(auth)).providers).toEqual([]);
    expect((await auth.$context).trustedOrigins).not.toContain(oidc.issuer);
  });

  it('forgets the provider even when it cannot be reached', async () => {
    const auth = makeAuth({ settings: { providerTimeoutMs: 1000 } });
    await pair(auth);
    await oidc.close();
    await expect(auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } })).resolves.toMatchObject({
      deletedAtProvider: DeleteOutcome.Unreachable,
    });
    expect((await list(auth)).providers).toEqual([]);
  });

  it('answers an unknown id as not found, and a caller canPair refuses as forbidden', async () => {
    const auth = makeAuth();
    await pair(auth);
    await expect(auth.api.unpairOidcProvider({ body: { providerId: 'nope' } })).rejects.toEqual(
      refusal(OidcPairingErrorCode.NoSuchProvider),
    );
    allowed = false;
    await expect(auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } })).rejects.toEqual(
      refusal(OidcPairingErrorCode.NotAllowed),
    );
  });
});

describe("the environment's provider", () => {
  it('is written at boot, listed as set by the environment, and signs in', async () => {
    const auth = makeAuth({ pinned: pinnedAt(oidc) });
    expect((await list(auth)).providers).toEqual([
      { providerId: 'oidc', name: 'Company SSO', source: 'env', issuer: oidc.issuer },
    ]);
    expect(await signIn(auth, 'oidc')).toBe('owner@example.com');
    await expect(auth.api.unpairOidcProvider({ body: { providerId: 'oidc' } })).rejects.toEqual(
      refusal(OidcPairingErrorCode.SetByEnvironment),
    );
  });

  it('signs in when its issuer ends in a slash', async () => {
    const slashed = await startFakeOidc('/');
    try {
      const db = emptyDb();
      expect(await signIn(makeAuth({ db, pinned: pinnedAt(slashed) }), 'oidc')).toBe('owner@example.com');
      expect(discoveryEndpointOf(db)).toBe(`${slashed.issuer}.well-known/openid-configuration`);
    } finally {
      await slashed.close();
    }
  });

  it('keeps paired providers beside it, and its issuer counts as paired', async () => {
    const second = await startFakeOidc();
    try {
      const auth = makeAuth({ pinned: pinnedAt(oidc) });
      await expect(pair(auth)).rejects.toEqual(refusal(OidcPairingErrorCode.AlreadyPaired));
      await pair(auth, second.setupUrl());
      const sources = (await list(auth)).providers.map(({ providerId, source }) => [providerId, source]);
      expect(sources.sort()).toEqual([
        ['heautou', 'paired'],
        ['oidc', 'env'],
      ]);
    } finally {
      await second.close();
    }
  });

  it('follows the environment across boots, and leaves pairings alone', async () => {
    const second = await startFakeOidc();
    try {
      const db = emptyDb();
      await pair(makeAuth({ db, pinned: pinnedAt(oidc, 'Before') }), second.setupUrl());

      const renamed = makeAuth({ db, pinned: pinnedAt(oidc, 'After') });
      const names = (await list(renamed)).providers.map(({ name }) => name);
      expect(names.sort()).toEqual(['After', 'heautou']);

      const unset = makeAuth({ db, pinned: null });
      expect((await list(unset)).providers).toEqual([expect.objectContaining({ providerId: 'heautou' })]);
      // The pairing is trusted again at boot, from the database.
      expect(await signIn(unset, 'heautou')).toBe('owner@example.com');
    } finally {
      await second.close();
    }
  });

  it("refuses its first request when the environment's id belongs to a row it did not write", async () => {
    const db = emptyDb();
    db.ssoProvider.push({ id: 'row-1', providerId: 'oidc', issuer: 'https://id.example.com', domain: 'example.com' });
    await expect(list(makeAuth({ db, pinned: pinnedAt(oidc) }))).rejects.toThrow('kept for the provider');
  });

  it('is left alone by an instance not given one', async () => {
    const db = emptyDb();
    await list(makeAuth({ db, pinned: pinnedAt(oidc) }));
    const describing = makeAuth({ db });
    expect((await list(describing)).providers.map(({ source }) => source)).toEqual(['env']);
  });
});

describe('account links', () => {
  let second: FakeOidc;

  beforeEach(async () => {
    second = await startFakeOidc();
    // Two providers that number their users alike: one subject, two people.
    oidc.user = { sub: '1', email: 'admin@example.com', emailVerified: true, name: 'Admin' };
    second.user = { sub: '1', email: 'someone@example.com', emailVerified: true, name: 'Someone' };
  });

  afterEach(async () => {
    await second.close();
  });

  function unpair(auth: TestAuth) {
    return auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } });
  }

  function linkedProviders(db: Db) {
    return db.account.map(({ providerId }) => providerId);
  }

  function link(db: Db, providerId: string, accountId: string) {
    const now = new Date();
    const userId = 'user-of-the-link';
    db.user.push({
      id: userId,
      email: 'linked@example.com',
      name: 'Linked',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    db.account.push({ id: `link-${providerId}`, providerId, accountId, userId, createdAt: now, updatedAt: now });
  }

  it('go with the provider, so the next one under its id signs in its own users', async () => {
    const db = emptyDb();
    const auth = makeAuth({ db });
    await pair(auth);
    expect(await signIn(auth, 'heautou')).toBe('admin@example.com');
    await unpair(auth);
    expect(linkedProviders(db)).toEqual([]);

    await expect(pair(auth, second.setupUrl())).resolves.toMatchObject({ providerId: 'heautou' });
    expect(await signIn(auth, 'heautou')).toBe('someone@example.com');
  });

  it('are made again by verified address when the same provider is paired again', async () => {
    const db = emptyDb();
    const auth = makeAuth({ db });
    await pair(auth);
    await signIn(auth, 'heautou');
    await unpair(auth);
    await pair(auth);
    expect(await signIn(auth, 'heautou')).toBe('admin@example.com');
    expect(db.user).toHaveLength(1);
  });

  it("are left alone when they are another provider's, or a password", async () => {
    const db = emptyDb();
    link(db, 'other', '1');
    link(db, 'credential', 'user-of-the-link');
    const auth = makeAuth({ db });
    await pair(auth);
    await signIn(auth, 'heautou');
    await unpair(auth);
    expect(linkedProviders(db)).toEqual(['other', 'credential']);
  });

  it('keep an id from being used again while any still hold it', async () => {
    const db = emptyDb();
    link(db, 'heautou', '1');
    const auth = makeAuth({ db });
    await expect(pair(auth)).resolves.toMatchObject({ providerId: 'heautou-2' });
    expect(await signIn(auth, 'heautou-2')).toBe('admin@example.com');
  });

  it('never put passwords or another sign-in method under a pairing', async () => {
    const db = emptyDb();
    const auth = makeAuth({ db });
    await expect(pair(auth, oidc.setupUrl('credential'))).resolves.toMatchObject({ providerId: 'credential-2' });
    const social = makeAuth({ socialProviders: { google: { clientId: 'id', clientSecret: 'secret' } } });
    await expect(pair(social, oidc.setupUrl('Google'))).resolves.toMatchObject({ providerId: 'google-2' });
  });

  it('never lose a password to unpairing a provider already kept under its id', async () => {
    const db = emptyDb();
    link(db, 'credential', 'user-of-the-link');
    db.ssoProvider.push({
      id: 'row-1',
      providerId: 'credential',
      issuer: oidc.issuer,
      domain: '127.0.0.1',
      source: 'paired',
    });
    const auth = makeAuth({ db });
    await auth.api.unpairOidcProvider({ body: { providerId: 'credential' } });
    expect((await list(auth)).providers).toEqual([]);
    expect(linkedProviders(db)).toEqual(['credential']);
  });

  it("go when the environment's provider moves to another issuer", async () => {
    const db = emptyDb();
    expect(await signIn(makeAuth({ db, pinned: pinnedAt(oidc) }), 'oidc')).toBe('admin@example.com');
    expect(await signIn(makeAuth({ db, pinned: pinnedAt(second) }), 'oidc')).toBe('someone@example.com');
  });

  it("go when the environment's provider is removed, before another takes its id", async () => {
    const db = emptyDb();
    expect(await signIn(makeAuth({ db, pinned: pinnedAt(oidc) }), 'oidc')).toBe('admin@example.com');
    await list(makeAuth({ db, pinned: null }));
    expect(linkedProviders(db)).toEqual([]);
    expect(await signIn(makeAuth({ db, pinned: pinnedAt(second) }), 'oidc')).toBe('someone@example.com');
  });

  it("stay when the environment's provider is only renamed, or its issuer gains a slash", async () => {
    const db = emptyDb();
    await signIn(makeAuth({ db, pinned: pinnedAt(oidc, 'Before') }), 'oidc');
    await list(makeAuth({ db, pinned: pinnedAt(oidc, 'After') }));
    await list(makeAuth({ db, pinned: { ...pinnedAt(oidc), issuer: `${oidc.issuer}/` } }));
    expect(linkedProviders(db)).toEqual(['oidc']);
  });

  it("stay when the environment's provider is first written, for an app moving over with the id", async () => {
    const db = emptyDb();
    link(db, 'oidc', '1');
    expect(await signIn(makeAuth({ db, pinned: pinnedAt(oidc) }), 'oidc')).toBe('linked@example.com');
  });
});

describe('starting up', () => {
  it('reads nothing from the database until the first request', async () => {
    const db = emptyDb();
    const reads = vi.fn();
    const watched = new Proxy(db, {
      get(target, key) {
        if (key === 'ssoProvider') {
          reads();
        }
        return Reflect.get(target, key);
      },
    });
    const auth = makeAuth({ db: watched, pinned: pinnedAt(oidc) });
    await auth.$context;
    expect(reads).not.toHaveBeenCalled();
    await list(auth);
    expect(reads).toHaveBeenCalled();
  });
});

describe('what the app adds to a pairing', () => {
  it('registers its extra client metadata, under the fields sign-in needs', async () => {
    const auth = makeAuth({
      clientMetadata: ({ baseURL }) => ({
        client_uri: baseURL,
        client_name: 'not this',
        logo_uri: 'https://x.test/l.png',
      }),
    });
    await pair(auth);
    expect(oidc.registrations[0]).toMatchObject({
      client_name: 'test-app',
      client_uri: `${APP}/api/auth`,
      logo_uri: 'https://x.test/l.png',
      redirect_uris: [`${APP}/api/auth/sso/callback/heautou`],
    });
  });

  it('tells afterPair the setup token and the discovery document', async () => {
    const afterPair = vi.fn();
    await pair(makeAuth({ afterPair }));
    expect(afterPair).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'heautou',
        setup: expect.objectContaining({ issuer: oidc.issuer, token: OIDC_SETUP_TOKEN }),
        provider: expect.objectContaining({ document: expect.objectContaining({ issuer: oidc.issuer }) }),
        client: expect.objectContaining({ clientId: OIDC_CLIENT_ID }),
      }),
    );
  });

  it('undoes the pairing when afterPair throws', async () => {
    const auth = makeAuth({
      afterPair: () => {
        throw new Error('device client refused');
      },
    });
    await expect(pair(auth)).rejects.toThrow('device client refused');
    expect((await list(auth)).providers).toEqual([]);
    expect(oidc.deletions).toEqual([`Bearer ${OIDC_REGISTRATION_TOKEN}`]);
  });

  it('tells afterUnpair, and unpairs even when it throws', async () => {
    const afterUnpair = vi.fn(() => {
      throw new Error('device client gone already');
    });
    const auth = makeAuth({ afterUnpair });
    await pair(auth);
    await auth.api.unpairOidcProvider({ body: { providerId: 'heautou' } });
    expect(afterUnpair).toHaveBeenCalledWith({
      providerId: 'heautou',
      issuer: oidc.issuer,
      deletedAtProvider: DeleteOutcome.Removed,
    });
    expect((await list(auth)).providers).toEqual([]);
  });
});

describe('naming a new account', () => {
  it("takes the provider's name claim", async () => {
    expect(await signedInName({ name: 'Ada Lovelace', preferredUsername: 'ada' })).toBe('Ada Lovelace');
  });

  it('falls back to preferred_username, then to the local part of the address', async () => {
    expect(await signedInName({ preferredUsername: 'countess' })).toBe('countess');
    expect(await signedInName({})).toBe('owner');
  });
});

async function signedInName(claims: { name?: string; preferredUsername?: string }): Promise<string> {
  oidc.user = { sub: 'user-1', email: 'owner@example.com', emailVerified: true, ...claims };
  const db = emptyDb();
  const auth = makeAuth({ db });
  await pair(auth);
  expect(await signIn(auth, 'heautou')).toBe('owner@example.com');
  const [user] = db.user;
  return String(user?.name);
}

describe("@better-auth/sso's own endpoints", () => {
  it('cannot read a paired provider, so its secrets stay in the database', async () => {
    const auth = makeAuth();
    await pair(auth);
    const headers = await signedInHeaders(auth);
    await expect(auth.api.getSSOProvider({ query: { providerId: 'heautou' }, headers })).rejects.toThrow();
    expect((await auth.api.listSSOProviders({ headers })).providers).toEqual([]);
  });
});

describe('signing in', () => {
  it('hands the app a one-time token instead of a session cookie', async () => {
    const auth = makeAuth();
    await pair(auth);
    const { location, cookies, callback } = await browserSignIn(auth, 'heautou');
    expect(`${location.origin}${location.pathname}`).toBe(`${APP}/auth/sso`);
    const cookieNames = (await auth.$context).authCookies;
    expect(cookies).not.toContain(cookieNames.sessionToken.name);
    expect(callback.headers.get('set-auth-token')).toBeNull();

    const token = location.searchParams.get('token') ?? '';
    const verified = await auth.api.verifyOidcSignIn({ body: { token } });
    expect(verified).toEqual({ token: expect.any(String), userId: expect.any(String) });
    await expect(auth.api.verifyOidcSignIn({ body: { token } })).rejects.toEqual(
      refusal(OidcPairingErrorCode.InvalidSignIn),
    );
  });

  it('leaves no piece of a session cookie too large for one', async () => {
    oidc.user = { ...oidc.user, name: 'x'.repeat(6000) };
    const auth = makeAuth({ cookieCache: true });
    await pair(auth);
    const { location, cookies } = await browserSignIn(auth, 'heautou');
    expect(location.searchParams.get('token')).not.toBeNull();
    const { sessionToken, sessionData } = (await auth.$context).authCookies;
    const left = cookies.filter((name) => [sessionToken, sessionData].some((cookie) => name.startsWith(cookie.name)));
    expect(left).toEqual([]);
  });

  it('refuses a token past its time', async () => {
    const auth = makeAuth({ settings: { handOffTokenTtlMinutes: 0 } });
    await pair(auth);
    const { location } = await browserSignIn(auth, 'heautou');
    await expect(
      auth.api.verifyOidcSignIn({ body: { token: location.searchParams.get('token') ?? '' } }),
    ).rejects.toEqual(refusal(OidcPairingErrorCode.InvalidSignIn));
  });

  it('signs an existing account in by the address the provider vouches for', async () => {
    const auth = makeAuth();
    await pair(auth);
    const headers = await signedInHeaders(auth, 'owner@example.com');
    const existing = await auth.api.getSession({ headers });
    const { location } = await browserSignIn(auth, 'heautou');
    const verified = await auth.api.verifyOidcSignIn({ body: { token: location.searchParams.get('token') ?? '' } });
    expect(verified.userId).toBe(existing?.user.id);
  });

  it('sends the browser back to the login page when the sign-in cannot start or is refused', async () => {
    const auth = makeAuth();
    await pair(auth);
    const unknown = await browserSignIn(auth, 'nope');
    expect(unknown.location.pathname).toBe('/login');
    expect(unknown.location.searchParams.get('error')).toBeTruthy();

    oidc.user = { sub: 'no-address', email: '', emailVerified: false };
    const refused = await browserSignIn(auth, 'heautou');
    expect(refused.location.pathname).toBe('/login');
    expect(refused.location.searchParams.get('error')).toBe('invalid_provider');
    expect(refused.location.searchParams.has('token')).toBe(false);
  });

  it("leaves better-auth's session cookie in place when the hand-off is a cookie", async () => {
    const auth = makeAuth({ handOff: HandOff.Cookie });
    await pair(auth);
    const { location, cookies } = await browserSignIn(auth, 'heautou');
    expect(location.toString()).toBe(`${APP}/auth/sso`);
    expect(cookies).toContain((await auth.$context).authCookies.sessionToken.name);
  });
});

describe('a per-request base URL', () => {
  const LAN = { 'x-forwarded-host': 'lan.test:3005', 'x-forwarded-proto': 'http' };

  it('pairs with a redirect URI on the address the caller used, and signs in there', async () => {
    const auth = makeAuth({ dynamicBaseURL: true });
    await auth.api.pairOidcProvider({ body: { setupUrl: oidc.setupUrl() }, headers: new Headers(LAN) });
    expect(oidc.registeredRedirects).toEqual(['http://lan.test:3005/api/auth/sso/callback/heautou']);

    const start = await auth.handler(
      new Request('http://localhost/api/auth/oidc-pairing/sign-in/heautou', { headers: LAN }),
    );
    const authorized = await fetch(start.headers.get('location') ?? '', { redirect: 'manual' });
    const back = new URL(authorized.headers.get('location') ?? '');
    const callback = await auth.handler(
      new Request(`http://localhost${back.pathname}${back.search}`, {
        headers: { ...LAN, cookie: cookieHeader(start.headers.getSetCookie()) },
      }),
    );
    const landed = new URL(callback.headers.get('location') ?? '');
    expect(`${landed.origin}${landed.pathname}`).toBe('http://lan.test:3005/auth/sso');
    await expect(
      auth.api.verifyOidcSignIn({ body: { token: landed.searchParams.get('token') ?? '' } }),
    ).resolves.toMatchObject({ token: expect.any(String) });
  });
});
