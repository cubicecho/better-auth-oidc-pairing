import type { AuthContext } from 'better-auth';
import type { StoredProvider } from './providers.ts';

// Trusting the origins sign-in fetches a provider from (plan, D1 and D10). better-auth trusts only
// public hosts by default, and a self-hosted provider is usually on a LAN. Two lists have to know:
//
// - the options' `trustedOrigins`, which `auth.handler` rebuilds on every request (the callback), and
//   which the plugin feeds through a function reading `origins()`;
// - the context's own list, built once when the instance is created, which `auth.api` calls (the
//   sign-in start) check against. `sync` adds to it and removes from it in place.
//
// Each process keeps its own copy, so this holds for one server process per database.

/** The trusted origins this package is responsible for. */
export interface OriginTrust {
  /** What the options' `trustedOrigins` function answers. */
  origins(): string[];
  /**
   * Makes both lists trust exactly the origins `providers` need, leaving every origin the app trusts
   * itself as it was.
   */
  sync(providers: StoredProvider[]): void;
}

/**
 * Starts keeping the trust for one auth instance.
 *
 * @param context - The instance's context, as the plugin's `init` gets it. Never a request's copy:
 * the handler's copy has its own list, rebuilt per request.
 * @returns The trust, empty until the first `sync`.
 */
export function createOriginTrust(context: AuthContext): OriginTrust {
  const live = context.trustedOrigins;
  // What this package pushed into the live list, so an origin the app listed itself is never removed.
  const added = new Set<string>();
  let current = new Set<string>();
  return {
    origins: () => [...current],
    sync(providers) {
      const wanted = new Set(providers.flatMap((provider) => provider.origins));
      for (const origin of added) {
        const isStale = wanted.has(origin) === false;
        if (isStale) {
          const index = live.indexOf(origin);
          if (index !== -1) {
            live.splice(index, 1);
          }
          added.delete(origin);
        }
      }
      for (const origin of wanted) {
        const isNew = live.includes(origin) === false;
        if (isNew) {
          live.push(origin);
          added.add(origin);
        }
      }
      current = wanted;
    },
  };
}
