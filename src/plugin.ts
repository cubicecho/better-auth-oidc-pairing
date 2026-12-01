import { type SSOOptions, sso } from '@better-auth/sso';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import * as z from 'zod';
import { SSO_CALLBACK_PATH, SSO_PROVIDER_MODEL } from './consts.ts';
import { PAIRING_DEFAULTS, type PairingSettings } from './defaults.ts';
import { PairingError, PairingFailure } from './errors.ts';
import { consumeHandOffToken, HandOff, mintHandOffToken, stripSessionCookies } from './hand-off.ts';
import { fallbackName } from './names.ts';
import { LIST_METADATA, PAIR_METADATA, UNPAIR_METADATA, VERIFY_METADATA } from './openapi.ts';
import {
  createPairedProvider,
  deleteProvider,
  findProvider,
  listProviders,
  type PinnedProvider,
  PROVIDER_FIELDS,
  ProviderSource,
  pairedProviderRow,
  type StoredProvider,
  syncPinnedProvider,
  unusedProviderId,
} from './providers.ts';
import {
  type DeleteOutcome,
  deleteClient,
  type ProviderMetadata,
  type RegisteredClient,
  registerClient,
} from './registration.ts';
import { parseSetupUrl, type SetupUrl, trimTrailingSlashes } from './setup-url.ts';
import { createOriginTrust, type OriginTrust } from './trust.ts';

/** The codes this plugin's refusals carry, besides a `PairingFailure` for a pairing the provider turned down. */
export const OidcPairingErrorCode = {
  /** `canPair` said no. */
  NotAllowed: 'NOT_ALLOWED_TO_PAIR',
  /** The issuer is already a provider here. */
  AlreadyPaired: 'ALREADY_PAIRED',
  /** `maxPairedProviders` are paired already. */
  TooManyProviders: 'TOO_MANY_PROVIDERS',
  /** No provider this plugin keeps has the id. */
  NoSuchProvider: 'NO_SUCH_PROVIDER',
  /** The provider is the environment's, which only the environment changes. */
  SetByEnvironment: 'SET_BY_ENVIRONMENT',
  /** The sign-in's one-time token is unknown, spent or expired. */
  InvalidSignIn: 'INVALID_SIGN_IN',
  /** The sign-in could not start; the provider's own reason is not known. */
  SignInFailed: 'sign_in_failed',
} as const;
/** One of the values in `OidcPairingErrorCode`. */
export type OidcPairingErrorCode = (typeof OidcPairingErrorCode)[keyof typeof OidcPairingErrorCode];

/** Who is asking, for the app's `canPair` rule. */
export interface PairingCaller {
  /** The signed-in user, or null for a caller with no session (a new instance's login page). */
  userId: string | null;
}

/** How the plugin is set up. */
export interface OidcPairingOptions {
  /** What the app asks providers to call it. */
  clientName: string;
  /** Whether a caller may pair, unpair and see issuers. The app's rule: an owner, an admin, anyone on a new instance. Only `true` is a yes. */
  canPair(caller: PairingCaller): boolean | Promise<boolean>;
  /**
   * The provider set in the app's environment, kept fixed beside paired ones: null for none, which
   * removes one written before. Left out, the environment's row is not touched at all, which is what an
   * instance that only describes the endpoints wants.
   */
  pinned?: PinnedProvider | null;
  /**
   * More client metadata to register with each provider (RFC 7591), such as `client_uri`. A function
   * gets the base URL the pairing request came in on.
   */
  clientMetadata?:
    | Readonly<Record<string, unknown>>
    | ((request: { baseURL: string }) => Readonly<Record<string, unknown>>);
  /**
   * Runs once a provider is paired and stored, before the pairing answers. It can register more
   * clients with the same setup token, and keep them in the app's own tables. If it throws, the
   * pairing is undone (the row deleted and the client deleted at the provider) and the error passed on.
   */
  afterPair?(event: PairedEvent): void | Promise<void>;
  /**
   * Runs once a provider is unpaired and forgotten, for what `afterPair` kept. What it throws is
   * logged, not passed on: the provider is gone either way.
   */
  afterUnpair?(event: UnpairedEvent): void | Promise<void>;
  /**
   * Where a finished sign-in sends the browser: the app's page that spends the one-time token. A path
   * (`/auth/sso`) is taken on the origin the request came in on, for an app with a per-request base URL.
   */
  signedInURL: string;
  /** Where a failed sign-in sends the browser, with `?error=<code>`: the login page. A path as for `signedInURL`. */
  errorURL: string;
  /** How a finished sign-in reaches the app. Defaults to a one-time token. */
  handOff?: HandOff;
  /** Settings to use instead of `PAIRING_DEFAULTS`. */
  settings?: Partial<PairingSettings>;
}

/** What `afterPair` is told. */
export interface PairedEvent {
  providerId: string;
  name: string;
  /** The setup URL taken apart, token included, for registering more clients with it. Never store or log the token. */
  setup: SetupUrl;
  /** The provider's discovery document, checked as the issuer's own. */
  provider: ProviderMetadata;
  /** The client the pairing registered. */
  client: RegisteredClient;
  /** The base URL the pairing request came in on. */
  baseURL: string;
}

/** What `afterUnpair` is told. */
export interface UnpairedEvent {
  providerId: string;
  issuer: string;
  /** How deleting the client at the provider went. */
  deletedAtProvider: DeleteOutcome;
}

/** `@better-auth/sso`'s sign-in endpoint, which the start route calls in-process. */
type SignInSSO = ReturnType<typeof sso>['endpoints']['signInSSO'];

/** A provider as the endpoints answer it. */
export interface ProviderSummary {
  providerId: string;
  name: string;
  source: ProviderSource;
  /** Only for a caller `canPair` lets in. */
  issuer: string | null;
}

/** The status codes the refusals use, by better-auth's names. */
const PAIRING_FAILURE_STATUS: Record<PairingFailure, 'BAD_REQUEST' | 'TOO_MANY_REQUESTS'> = {
  [PairingFailure.BadUrl]: 'BAD_REQUEST',
  [PairingFailure.NotAProvider]: 'BAD_REQUEST',
  [PairingFailure.NoRegistration]: 'BAD_REQUEST',
  [PairingFailure.Expired]: 'BAD_REQUEST',
  [PairingFailure.Refused]: 'BAD_REQUEST',
  [PairingFailure.RateLimited]: 'TOO_MANY_REQUESTS',
  [PairingFailure.NotManaged]: 'BAD_REQUEST',
};

/**
 * The pairing plugin: list, pair and unpair OIDC providers, kept as `@better-auth/sso` providers, with
 * the environment's provider written at the first request, a start route for the browser and the one-time-token
 * hand-off. `oidcPairingPlugins` installs it after the `sso()` it needs.
 *
 * @param options - How it is set up.
 * @param signInSSO - The sign-in endpoint of the `sso()` installed beside it.
 * @returns The plugin.
 */
export function oidcPairing(
  options: OidcPairingOptions,
  signInSSO: SignInSSO,
  onInit?: (context: AuthContext) => void,
) {
  const settings = { ...PAIRING_DEFAULTS, ...options.settings };
  const handOff = options.handOff ?? HandOff.OneTimeToken;
  // Set in `init`, which better-auth runs before any endpoint.
  let trust: OriginTrust | null = null;
  // The first read of the table, deferred to the first request so that building an instance (one that
  // only describes the endpoints, at codegen) never needs the database. Cleared on failure, so the
  // next request tries again.
  let loading: Promise<void> | null = null;

  /** Brings the trusted origins in line with the providers now stored. */
  const retrust = async (adapter: AuthContext['adapter']) => {
    trust?.sync(await listProviders(adapter));
  };

  /** Writes the environment's provider and trusts every stored one, once per instance. */
  const ready = (adapter: AuthContext['adapter']): Promise<void> => {
    loading ??= (async () => {
      if (options.pinned !== undefined) {
        await syncPinnedProvider(adapter, settings.pinnedProviderId, options.pinned);
      }
      await retrust(adapter);
    })().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };

  /** Reads the caller and the app's answer about them. Only `true` is a yes, whatever the rule really returns. */
  const callerMayPair = async (ctx: Parameters<typeof getSessionFromCtx>[0]) => {
    const session = await getSessionFromCtx(ctx);
    const answer: unknown = await options.canPair({ userId: session?.user.id ?? null });
    return answer === true;
  };

  /** Refuses a caller `canPair` turned away. */
  const requirePairing = async (ctx: Parameters<typeof getSessionFromCtx>[0]) => {
    const mayPair = await callerMayPair(ctx);
    if (mayPair === false) {
      throw new APIError('FORBIDDEN', {
        code: OidcPairingErrorCode.NotAllowed,
        message: 'Only someone allowed to change how people sign in can do that.',
      });
    }
  };

  return {
    id: 'oidc-pairing',
    schema: { [SSO_PROVIDER_MODEL]: { fields: PROVIDER_FIELDS } },
    init: (context: AuthContext) => {
      const originTrust = createOriginTrust(context);
      trust = originTrust;
      onInit?.(context);
      return {
        options: {
          // auth.handler calls it at the start of every request, so the table is read before the first one.
          trustedOrigins: async () => {
            await ready(context.adapter);
            return originTrust.origins();
          },
          // A provider's word on an address signs in to the account that has it, even one this instance
          // never checked itself. A default: the app's own setting wins (better-auth merges with defu).
          account: { accountLinking: { requireLocalEmailVerified: false } },
        },
      };
    },
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === `${SSO_CALLBACK_PATH}/:providerId` && handOff === HandOff.OneTimeToken,
          handler: createAuthMiddleware(async (ctx) => {
            const session = ctx.context.newSession;
            const headers = ctx.context.responseHeaders;
            // No session: a refusal, which @better-auth/sso has already sent to errorURL.
            if (!session || !headers) {
              return;
            }
            const token = await mintHandOffToken(
              ctx.context.internalAdapter,
              session.session.token,
              settings.handOffTokenTtlMinutes,
            );
            const { sessionToken, sessionData, dontRememberToken } = ctx.context.authCookies;
            stripSessionCookies(headers, [sessionToken.name, sessionData.name, dontRememberToken.name]);
            // The bearer plugin's copy of the session would otherwise ride along on the redirect.
            headers.delete('set-auth-token');
            const target = new URL(options.signedInURL, ctx.context.baseURL);
            target.searchParams.set('token', token);
            headers.set('location', target.toString());
          }),
        },
      ],
    },
    endpoints: {
      startOidcSignIn: createAuthEndpoint(
        // A path parameter, so graphql-better-auth leaves it to HTTP: it is a browser redirect.
        '/oidc-pairing/sign-in/:providerId',
        { method: 'GET' },
        async (ctx) => {
          try {
            await ready(ctx.context.adapter);
            const { headers, response } = await signInSSO({
              ...ctx,
              method: 'POST',
              body: {
                providerId: ctx.params.providerId,
                callbackURL: new URL(options.signedInURL, ctx.context.baseURL).toString(),
                errorCallbackURL: new URL(options.errorURL, ctx.context.baseURL).toString(),
              },
              headers: ctx.headers ?? new Headers(),
              returnHeaders: true,
            });
            return redirect(response.url, headers);
          } catch (error) {
            // An unknown provider or an untrusted origin throws rather than redirecting; send the browser back.
            const code =
              isAPIError(error) && typeof error.body?.code === 'string'
                ? error.body.code
                : OidcPairingErrorCode.SignInFailed;
            const target = new URL(options.errorURL, ctx.context.baseURL);
            target.searchParams.set('error', code);
            return redirect(target.toString(), new Headers());
          }
        },
      ),

      verifyOidcSignIn: createAuthEndpoint(
        '/oidc-pairing/verify',
        { method: 'POST', body: z.object({ token: z.string() }), metadata: VERIFY_METADATA },
        async (ctx) => {
          const { internalAdapter } = ctx.context;
          const sessionToken = await consumeHandOffToken(internalAdapter, ctx.body.token);
          const found = sessionToken === null ? null : await internalAdapter.findSession(sessionToken);
          const isLive = found !== null && found.session.expiresAt > new Date();
          if (found === null || isLive === false) {
            throw new APIError('BAD_REQUEST', {
              code: OidcPairingErrorCode.InvalidSignIn,
              message: 'This sign-in has expired or was used already. Sign in again.',
            });
          }
          return ctx.json({ token: found.session.token, userId: found.user.id });
        },
      ),

      listOidcProviders: createAuthEndpoint(
        '/oidc-pairing/providers',
        { method: 'GET', metadata: LIST_METADATA },
        async (ctx) => {
          await ready(ctx.context.adapter);
          const mayPair = await callerMayPair(ctx);
          const providers = await listProviders(ctx.context.adapter);
          return ctx.json({
            canPair: mayPair,
            providers: providers.map((provider) => summarize(provider, mayPair)),
          });
        },
      ),

      pairOidcProvider: createAuthEndpoint(
        '/oidc-pairing/pair',
        { method: 'POST', body: z.object({ setupUrl: z.string() }), metadata: PAIR_METADATA },
        async (ctx) => {
          await requirePairing(ctx);
          const { adapter, baseURL } = ctx.context;
          await ready(adapter);
          const setup = withPairingErrors(() => parseSetupUrl(ctx.body.setupUrl, settings.providerName));
          const providers = await listProviders(adapter);
          const isPaired = providers.some((provider) => trimTrailingSlashes(provider.issuer) === setup.issuer);
          if (isPaired) {
            throw new APIError('CONFLICT', {
              code: OidcPairingErrorCode.AlreadyPaired,
              message: `${setup.issuer} is already a sign-in provider here.`,
            });
          }
          const pairedCount = providers.filter((provider) => provider.source === ProviderSource.Paired).length;
          if (pairedCount >= settings.maxPairedProviders) {
            throw new APIError('BAD_REQUEST', {
              code: OidcPairingErrorCode.TooManyProviders,
              message: `At most ${settings.maxPairedProviders} providers can be paired. Remove one first.`,
            });
          }
          const providerId = await unusedProviderId(ctx.context, setup.name, settings);
          const redirectUri = `${baseURL}${SSO_CALLBACK_PATH}/${providerId}`;
          const metadata =
            typeof options.clientMetadata === 'function' ? options.clientMetadata({ baseURL }) : options.clientMetadata;
          const { client, provider } = await withPairingErrorsAsync(() =>
            registerClient(setup, { clientName: options.clientName, redirectUri, metadata }, settings),
          );
          const { clientSecret } = client;
          if (clientSecret === null) {
            await deleteClient(client, settings);
            throw toApiError(
              new PairingError(
                PairingFailure.Refused,
                'The provider registered this app without a client secret, which sign-in needs.',
              ),
            );
          }
          try {
            await createPairedProvider(
              adapter,
              pairedProviderRow(providerId, setup.name, { ...client, clientSecret }, provider),
            );
          } catch (error) {
            // Nothing points at the client now, so it goes too.
            await deleteClient(client, settings);
            throw error;
          }
          await retrust(adapter);
          if (options.afterPair) {
            try {
              await options.afterPair({ providerId, name: setup.name, setup, provider, client, baseURL });
            } catch (error) {
              // Undone as a pairing whose row failed to write: nothing is left half paired.
              await deleteProvider(adapter, providerId);
              await retrust(adapter);
              await deleteClient(client, settings);
              throw error instanceof PairingError ? toApiError(error) : error;
            }
          }
          return ctx.json({
            providerId,
            name: setup.name,
            source: ProviderSource.Paired,
            issuer: provider.issuer,
          } satisfies ProviderSummary);
        },
      ),

      unpairOidcProvider: createAuthEndpoint(
        '/oidc-pairing/unpair',
        { method: 'POST', body: z.object({ providerId: z.string() }), metadata: UNPAIR_METADATA },
        async (ctx) => {
          await requirePairing(ctx);
          const { adapter } = ctx.context;
          await ready(adapter);
          const provider = await findProvider(adapter, ctx.body.providerId);
          if (provider === null) {
            throw new APIError('NOT_FOUND', {
              code: OidcPairingErrorCode.NoSuchProvider,
              message: 'There is no such sign-in provider.',
            });
          }
          if (provider.source === ProviderSource.Env) {
            throw new APIError('FORBIDDEN', {
              code: OidcPairingErrorCode.SetByEnvironment,
              message: "This provider is set in the server's environment. Change it there.",
            });
          }
          const deletedAtProvider: DeleteOutcome = await deleteClient(provider, settings);
          // Forgotten whatever the provider said, so nobody is stuck with a provider they want gone.
          await deleteProvider(adapter, provider.providerId);
          await retrust(adapter);
          if (options.afterUnpair) {
            try {
              await options.afterUnpair({
                providerId: provider.providerId,
                issuer: provider.issuer,
                deletedAtProvider,
              });
            } catch (error) {
              ctx.context.logger.error(`[oidc-pairing] afterUnpair failed for ${provider.providerId}`, error);
            }
          }
          return ctx.json({ providerId: provider.providerId, deletedAtProvider });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

/**
 * The plugins a pairing app installs: `@better-auth/sso` set up so a pairing is the only way a provider
 * gets in, then `oidcPairing`.
 *
 * @param options - How pairing is set up.
 * @param [ssoOptions] - Anything else for `sso()`. `providersLimit` and `trustEmailVerified` are this
 * package's to set (plan: D1, and the account linking row) and are overridden.
 * @returns The two plugins, in the order better-auth must see them.
 */
export function oidcPairingPlugins(options: OidcPairingOptions, ssoOptions: SSOOptions = {}) {
  // The instance's context, from the pairing plugin's `init`, for naming accounts after sso makes them.
  let context: AuthContext | null = null;
  const ssoPlugin = sso({
    ...ssoOptions,
    // A new account with no name gets one (names.ts), then the app's own callback runs.
    provisionUser: async (data) => {
      const name = fallbackName(data.user, data.userInfo);
      if (name !== null && context !== null) {
        await context.internalAdapter.updateUser(data.user.id, { name });
        data.user.name = name;
      }
      await ssoOptions.provisionUser?.(data);
    },
    // The plugin's own /sso/register is closed: pairing is the only way a provider gets in.
    providersLimit: 0,
    // Linking by address needs it, and its warning's condition holds: nobody registers providers freely.
    trustEmailVerified: true,
  });
  const pairing = oidcPairing(options, ssoPlugin.endpoints.signInSSO, (initialized) => {
    context = initialized;
  });
  return [withOwnerlessProviders(ssoPlugin), pairing] as const;
}

/**
 * Makes the column for a provider's owner nullable: sso's providers are some user's, and this package's are
 * nobody's. Only that changes, so whatever sso was set up to call the column stays.
 *
 * @param ssoPlugin - The sso plugin.
 * @returns It, with the column nullable.
 */
function withOwnerlessProviders<Plugin extends { schema: { ssoProvider: { fields: Record<string, unknown> } } }>(
  ssoPlugin: Plugin,
): Plugin {
  const { ssoProvider } = ssoPlugin.schema;
  const userId = { ...Object(ssoProvider.fields.userId), required: false };
  return {
    ...ssoPlugin,
    schema: { ...ssoPlugin.schema, ssoProvider: { ...ssoProvider, fields: { ...ssoProvider.fields, userId } } },
  };
}

/** The status a browser redirect answers with. */
const FOUND = 302;

/**
 * Answers a browser with a redirect, carrying the cookies the step before set.
 *
 * @param location - Where to send it.
 * @param headers - Headers whose `set-cookie`s go along.
 * @returns The response.
 */
function redirect(location: string, headers: Headers): Response {
  const out = new Headers({ location });
  for (const cookie of headers.getSetCookie()) {
    out.append('set-cookie', cookie);
  }
  return new Response(null, { status: FOUND, headers: out });
}

/**
 * Answers a provider for a caller.
 *
 * @param provider - The provider.
 * @param mayPair - Whether the caller passes `canPair`, which decides whether they see the issuer.
 * @returns What the endpoints answer.
 */
function summarize(provider: StoredProvider, mayPair: boolean): ProviderSummary {
  return {
    providerId: provider.providerId,
    name: provider.name,
    source: provider.source,
    issuer: mayPair ? provider.issuer : null,
  };
}

/**
 * Turns a pairing failure into better-auth's error, with the failure as its code.
 *
 * @param error - The failure.
 * @returns The error to throw.
 */
function toApiError(error: PairingError): APIError {
  return new APIError(PAIRING_FAILURE_STATUS[error.reason], { code: error.reason, message: error.message });
}

/**
 * Runs a step that may throw a `PairingError`, answering it as better-auth's error.
 *
 * @param step - The step.
 * @returns What the step returns.
 */
function withPairingErrors<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw error instanceof PairingError ? toApiError(error) : error;
  }
}

/**
 * Runs an async step that may throw a `PairingError`, answering it as better-auth's error.
 *
 * @param step - The step.
 * @returns What the step resolves to.
 */
async function withPairingErrorsAsync<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw error instanceof PairingError ? toApiError(error) : error;
  }
}
