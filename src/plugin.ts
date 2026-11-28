import { type SSOOptions, sso } from '@better-auth/sso';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import * as z from 'zod';
import { SSO_CALLBACK_PATH, SSO_PROVIDER_MODEL } from './consts.ts';
import { PAIRING_DEFAULTS, type PairingSettings } from './defaults.ts';
import { PairingError, PairingFailure } from './errors.ts';
import { providerIdFor } from './provider-id.ts';
import {
  createPairedProvider,
  deleteProvider,
  findProvider,
  listProviders,
  type PinnedProvider,
  PROVIDER_FIELDS,
  ProviderSource,
  type StoredProvider,
  syncPinnedProvider,
  takenProviderIds,
} from './providers.ts';
import { type DeleteOutcome, deleteClient, registerClient } from './registration.ts';
import { parseSetupUrl, trimTrailingSlashes } from './setup-url.ts';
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
  /** Whether a caller may pair, unpair and see issuers. The app's rule: an owner, an admin, anyone on a new instance. */
  canPair(caller: PairingCaller): boolean | Promise<boolean>;
  /** The provider set in the app's environment, or null for none. It is kept fixed beside paired ones. */
  pinned?: PinnedProvider | null;
  /** Settings to use instead of `PAIRING_DEFAULTS`. */
  settings?: Partial<PairingSettings>;
}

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
 * the environment's provider written at boot. Install it after `sso()`, or use `oidcPairingPlugins`.
 *
 * @param options - How it is set up.
 * @returns The plugin.
 */
export function oidcPairing(options: OidcPairingOptions) {
  const settings = { ...PAIRING_DEFAULTS, ...options.settings };
  // Set in `init`, which better-auth runs before any endpoint.
  let trust: OriginTrust | null = null;

  /** Brings the trusted origins in line with the providers now stored. */
  const retrust = async (adapter: AuthContext['adapter']) => {
    trust?.sync(await listProviders(adapter));
  };

  /** Reads the caller and the app's answer about them. */
  const callerMayPair = async (ctx: Parameters<typeof getSessionFromCtx>[0]) => {
    const session = await getSessionFromCtx(ctx);
    return options.canPair({ userId: session?.user.id ?? null });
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
    init: async (context: AuthContext) => {
      await syncPinnedProvider(context.adapter, settings.pinnedProviderId, options.pinned ?? null);
      const originTrust = createOriginTrust(context);
      originTrust.sync(await listProviders(context.adapter));
      trust = originTrust;
      return { options: { trustedOrigins: async () => originTrust.origins() } };
    },
    endpoints: {
      listOidcProviders: createAuthEndpoint('/oidc-pairing/providers', { method: 'GET' }, async (ctx) => {
        const mayPair = await callerMayPair(ctx);
        const providers = await listProviders(ctx.context.adapter);
        return ctx.json({
          canPair: mayPair,
          providers: providers.map((provider) => summarize(provider, mayPair)),
        });
      }),

      pairOidcProvider: createAuthEndpoint(
        '/oidc-pairing/pair',
        { method: 'POST', body: z.object({ setupUrl: z.string() }) },
        async (ctx) => {
          await requirePairing(ctx);
          const { adapter } = ctx.context;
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
          const providerId = providerIdFor(setup.name, await takenProviderIds(adapter), settings);
          const redirectUri = `${ctx.context.baseURL}${SSO_CALLBACK_PATH}/${providerId}`;
          const { client, provider } = await withPairingErrorsAsync(() =>
            registerClient(setup, { clientName: options.clientName, redirectUri }, settings),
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
            await createPairedProvider(adapter, providerId, setup.name, { ...client, clientSecret }, provider);
          } catch (error) {
            // Nothing points at the client now, so it goes too.
            await deleteClient(client, settings);
            throw error;
          }
          await retrust(adapter);
          return ctx.json({
            providerId,
            name: setup.name,
            source: ProviderSource.Paired,
            issuer: setup.issuer,
          } satisfies ProviderSummary);
        },
      ),

      unpairOidcProvider: createAuthEndpoint(
        '/oidc-pairing/unpair',
        { method: 'POST', body: z.object({ providerId: z.string() }) },
        async (ctx) => {
          await requirePairing(ctx);
          const { adapter } = ctx.context;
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
  return [
    sso({
      ...ssoOptions,
      // The plugin's own /sso/register is closed: pairing is the only way a provider gets in.
      providersLimit: 0,
      // Linking by address needs it, and its warning's condition holds: nobody registers providers freely.
      trustEmailVerified: true,
    }),
    oidcPairing(options),
  ] as const;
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
