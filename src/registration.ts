import { DISCOVERY_PATH, HttpStatus } from './consts.ts';
import { PAIRING_DEFAULTS, type PairingSettings } from './defaults.ts';
import { PairingError, PairingFailure } from './errors.ts';
import { type SetupUrl, trimTrailingSlashes } from './setup-url.ts';

// The protocol half of pairing, with no better-auth in it: read the issuer's discovery document,
// register a client at its registration endpoint with the setup token (RFC 7591), and later delete
// that client with its registration access token (RFC 7592).
//
// The setup token is a credential. It is sent once, to the endpoint the issuer's own discovery
// document names, and is never put in an error, a return value or a log.

/** How a confidential client sends its secret to the token endpoint. */
export const ClientAuthMethod = {
  /** HTTP Basic, the OIDC spec's default. */
  Basic: 'client_secret_basic',
  /** In the form body. */
  Post: 'client_secret_post',
} as const;
/** One of the values in `ClientAuthMethod`. */
export type ClientAuthMethod = (typeof ClientAuthMethod)[keyof typeof ClientAuthMethod];

/** What an issuer's discovery document says, once it has been checked as the issuer's own. */
export interface ProviderMetadata {
  /** The issuer, spelled as the document spells it. */
  issuer: string;
  registrationEndpoint: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  /** Absent when the provider puts every claim in the id token. */
  userinfoEndpoint: string | null;
  /** The whole discovery document, for what this package doesn't read itself (a device authorization endpoint). */
  document: Readonly<Record<string, unknown>>;
}

/** What the app asks to be registered as. */
export interface ClientRequest {
  /** What the provider shows its users the app is called. */
  clientName: string;
  /** The one callback the provider may send the browser back to. */
  redirectUri: string;
  /**
   * More client metadata to register (RFC 7591 section 2), such as `client_uri`. The fields sign-in
   * depends on (name, redirect URIs, auth method, grant and response types) are this package's and win.
   */
  metadata?: Readonly<Record<string, unknown>>;
}

/** The client the provider registered, and what deletes it again. */
export interface RegisteredClient {
  issuer: string;
  clientId: string;
  /** Absent for a public client. */
  clientSecret: string | null;
  /** The method the provider registered, which may not be the one asked for. */
  clientAuth: ClientAuthMethod;
  /** RFC 7592: what authorizes deleting the client. Absent when the provider offers no management. */
  registrationAccessToken: string | null;
  /** RFC 7592: where the client is deleted. */
  registrationClientUri: string | null;
}

/** The part of a pairing `deleteClient` needs. */
export type ClientRegistration = Pick<RegisteredClient, 'registrationAccessToken' | 'registrationClientUri'>;

/** How deleting a client at the provider went. Whatever it says, the app forgets the pairing. */
export const DeleteOutcome = {
  /** The provider deleted it. */
  Removed: 'REMOVED',
  /** The provider says it was already gone (401 or 404). */
  AlreadyGone: 'ALREADY_GONE',
  /** The pairing has no registration access token or client URI, so there is nothing to call. */
  NotManaged: 'NOT_MANAGED',
  /** The provider answered with another status. */
  Refused: 'REFUSED',
  /** The provider could not be reached. */
  Unreachable: 'UNREACHABLE',
} as const;
/** One of the values in `DeleteOutcome`. */
export type DeleteOutcome = (typeof DeleteOutcome)[keyof typeof DeleteOutcome];

/** The answers to deleting that mean the client is gone. */
const GONE_STATUSES: readonly number[] = [HttpStatus.Unauthorized, HttpStatus.NotFound];

/**
 * The address of an issuer's discovery document.
 *
 * @param issuer - The issuer, with or without a trailing slash.
 * @returns The URL.
 */
export function discoveryUrl(issuer: string): string {
  return `${trimTrailingSlashes(issuer)}${DISCOVERY_PATH}`;
}

/**
 * Reads an issuer's discovery document and checks that it is the issuer's own.
 *
 * @param issuer - The issuer, with or without a trailing slash.
 * @param [overrides] - Settings to use instead of `PAIRING_DEFAULTS`.
 * @returns The issuer as its document spells it, and the endpoints pairing and sign-in need.
 * @throws A `PairingError`: `NOT_A_PROVIDER` when the document is missing, names another issuer or lacks
 * an endpoint sign-in needs; `NO_REGISTRATION` when it has no registration endpoint.
 */
export async function discover(issuer: string, overrides: Partial<PairingSettings> = {}): Promise<ProviderMetadata> {
  const settings = { ...PAIRING_DEFAULTS, ...overrides };
  const response = await call(discoveryUrl(issuer), { headers: { accept: 'application/json' } }, settings);
  const doc = response.ok ? await jsonBody(response) : {};
  const claimedIssuer = text(doc.issuer);
  // A document naming another issuer would have the setup token sent wherever it says.
  const isOwnDocument = claimedIssuer !== null && trimTrailingSlashes(claimedIssuer) === trimTrailingSlashes(issuer);
  if (isOwnDocument === false) {
    throw new PairingError(
      PairingFailure.NotAProvider,
      `${issuer} is not an OpenID Connect provider. Check the setup URL.`,
    );
  }
  if (text(doc.registration_endpoint) === null) {
    throw new PairingError(
      PairingFailure.NoRegistration,
      'This provider does not support pairing: it offers no Dynamic Client Registration endpoint.',
    );
  }
  const registrationEndpoint = endpoint(doc.registration_endpoint);
  const authorizationEndpoint = endpoint(doc.authorization_endpoint);
  const tokenEndpoint = endpoint(doc.token_endpoint);
  const jwksUri = endpoint(doc.jwks_uri);
  if (registrationEndpoint === null || authorizationEndpoint === null || tokenEndpoint === null || jwksUri === null) {
    throw new PairingError(
      PairingFailure.NotAProvider,
      `${issuer} is missing an endpoint pairing or sign-in needs, or has one that is not a URL. Check the provider's configuration.`,
    );
  }
  return {
    // Its spelling, not the setup URL's: ID tokens are checked against it character for character.
    issuer: claimedIssuer,
    registrationEndpoint,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri,
    userinfoEndpoint: text(doc.userinfo_endpoint),
    document: doc,
  };
}

/**
 * Registers the app with the provider a setup URL names (RFC 7591).
 *
 * @param setup - The setup URL, taken apart.
 * @param client - What to register the app as.
 * @param [overrides] - Settings to use instead of `PAIRING_DEFAULTS`.
 * @returns The client, and what is needed to delete it later. The caller stores it.
 * @throws A `PairingError` saying why nothing was registered.
 */
export async function registerClient(
  setup: SetupUrl,
  client: ClientRequest,
  overrides: Partial<PairingSettings> = {},
): Promise<{ client: RegisteredClient; provider: ProviderMetadata }> {
  const settings = { ...PAIRING_DEFAULTS, ...overrides };
  const provider = await discover(setup.issuer, settings);
  const response = await call(
    provider.registrationEndpoint,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${setup.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        ...client.metadata,
        client_name: client.clientName,
        redirect_uris: [client.redirectUri],
        token_endpoint_auth_method: ClientAuthMethod.Basic,
        grant_types: ['authorization_code'],
        response_types: ['code'],
      }),
    },
    settings,
  );
  if (response.ok === false) {
    throw await refusal(response, client.clientName);
  }
  const body = await jsonBody(response);
  const clientId = text(body.client_id);
  if (clientId === null) {
    throw new PairingError(
      PairingFailure.NotAProvider,
      `The provider registered ${client.clientName} but sent back no client id.`,
    );
  }
  return {
    provider,
    client: {
      issuer: provider.issuer,
      clientId,
      clientSecret: text(body.client_secret),
      // The provider's answer is what counts, not what was asked for.
      clientAuth:
        body.token_endpoint_auth_method === ClientAuthMethod.Post ? ClientAuthMethod.Post : ClientAuthMethod.Basic,
      registrationAccessToken: text(body.registration_access_token),
      registrationClientUri: text(body.registration_client_uri),
    },
  };
}

/**
 * Deletes a registered client at the provider (RFC 7592). Never throws: the app forgets the pairing
 * whatever this returns, so an operator is never stuck with a provider they want gone.
 *
 * @param registration - The client's registration access token and URI.
 * @param [overrides] - Settings to use instead of `PAIRING_DEFAULTS`.
 * @returns How it went, for the app to log.
 */
export async function deleteClient(
  registration: ClientRegistration,
  overrides: Partial<PairingSettings> = {},
): Promise<DeleteOutcome> {
  const { registrationAccessToken, registrationClientUri } = registration;
  if (registrationAccessToken === null || registrationClientUri === null) {
    return DeleteOutcome.NotManaged;
  }
  const { providerTimeoutMs } = { ...PAIRING_DEFAULTS, ...overrides };
  let response: Response;
  try {
    response = await fetch(registrationClientUri, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${registrationAccessToken}` },
      signal: AbortSignal.timeout(providerTimeoutMs),
    });
  } catch {
    return DeleteOutcome.Unreachable;
  }
  if (response.ok) {
    return DeleteOutcome.Removed;
  }
  const isGone = GONE_STATUSES.includes(response.status);
  return isGone ? DeleteOutcome.AlreadyGone : DeleteOutcome.Refused;
}

/** Metadata left out of an RFC 7592 update: what the server sets, and the secret, which the spec lets a client omit. */
const SERVER_SET_METADATA = [
  'registration_access_token',
  'registration_client_uri',
  'client_secret',
  'client_secret_expires_at',
  'client_id_issued_at',
];

/**
 * Moves a registered client to a new redirect URI (RFC 7592): reads its metadata, then writes it back
 * with `redirect_uris` replaced. For an app whose callback path changed.
 *
 * @param client - The client as stored, with its registration access token and URI.
 * @param redirectUri - The one redirect URI the client should have from now on, or a function of the
 * redirect URIs it has now, for a caller that keeps the origin it was paired on.
 * @param [overrides] - Settings to use instead of `PAIRING_DEFAULTS`.
 * @returns The client as the provider now has it. The provider may have rotated the secret or the
 * registration access token, so store this in place of the old one.
 * @throws A `PairingError`: `NOT_MANAGED` when the pairing has no registration access token,
 * `EXPIRED` when the provider no longer accepts it, `REFUSED` or `NOT_A_PROVIDER` otherwise.
 */
export async function updateClientRedirect(
  client: RegisteredClient,
  redirectUri: string | ((current: string[]) => string),
  overrides: Partial<PairingSettings> = {},
): Promise<RegisteredClient> {
  const { registrationAccessToken, registrationClientUri } = client;
  if (registrationAccessToken === null || registrationClientUri === null) {
    throw new PairingError(
      PairingFailure.NotManaged,
      'This provider gave no way to change the pairing, so it has to be paired again.',
    );
  }
  const settings = { ...PAIRING_DEFAULTS, ...overrides };
  const authorization = `Bearer ${registrationAccessToken}`;
  const read = await call(registrationClientUri, { headers: { authorization, accept: 'application/json' } }, settings);
  if (read.ok === false) {
    throw await updateRefusal(read);
  }
  const current = await jsonBody(read);
  const currentRedirects = Array.isArray(current.redirect_uris) ? current.redirect_uris.map(String) : [];
  const nextRedirect = typeof redirectUri === 'string' ? redirectUri : redirectUri(currentRedirects);
  const kept = Object.fromEntries(
    Object.entries(current).filter(([key]) => SERVER_SET_METADATA.includes(key) === false),
  );
  const written = await call(
    registrationClientUri,
    {
      method: 'PUT',
      headers: { authorization, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ...kept, client_id: client.clientId, redirect_uris: [nextRedirect] }),
    },
    settings,
  );
  if (written.ok === false) {
    throw await updateRefusal(written);
  }
  const body = await jsonBody(written);
  return {
    ...client,
    clientSecret: text(body.client_secret) ?? client.clientSecret,
    registrationAccessToken: text(body.registration_access_token) ?? registrationAccessToken,
    registrationClientUri: text(body.registration_client_uri) ?? registrationClientUri,
  };
}

/**
 * Turns a refused RFC 7592 read or update into what to tell the operator.
 *
 * @param response - The provider's answer.
 * @returns The error to throw.
 */
async function updateRefusal(response: Response): Promise<PairingError> {
  if (response.status === HttpStatus.Unauthorized || response.status === HttpStatus.NotFound) {
    return new PairingError(
      PairingFailure.Expired,
      'The provider no longer knows this pairing, so it has to be paired again.',
    );
  }
  const body = await jsonBody(response);
  const description = text(body.error_description) ?? text(body.error) ?? `it answered ${response.status}`;
  return new PairingError(PairingFailure.Refused, `The provider would not change the pairing: ${description}.`);
}

/**
 * Fetches with the pairing timeout, calling any network failure the provider being unreachable.
 *
 * @param url - What to fetch.
 * @param init - The request.
 * @param settings - The pairing settings, for the timeout.
 * @returns The response, whatever its status.
 * @throws A `PairingError` (`NOT_A_PROVIDER`) when nothing answered.
 */
async function call(url: string, init: RequestInit, settings: PairingSettings): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(settings.providerTimeoutMs) });
  } catch {
    const origin = URL.canParse(url) ? new URL(url).origin : 'the provider';
    throw new PairingError(PairingFailure.NotAProvider, `Could not reach ${origin}. Check the setup URL.`);
  }
}

/**
 * Turns a refused registration into what to tell the operator.
 *
 * @param response - The registration endpoint's answer.
 * @param clientName - What the app asked to be called, for the message.
 * @returns The error to throw.
 */
async function refusal(response: Response, clientName: string): Promise<PairingError> {
  const body = await jsonBody(response);
  const isSpentToken = response.status === HttpStatus.Unauthorized || body.error === 'invalid_token';
  if (isSpentToken) {
    return new PairingError(
      PairingFailure.Expired,
      'This setup URL has expired, was used already, or was cancelled. Ask your provider for a new one.',
    );
  }
  if (response.status === HttpStatus.TooManyRequests) {
    return new PairingError(
      PairingFailure.RateLimited,
      'The provider is turning requests away for now. Try again in a minute.',
    );
  }
  if (response.status === HttpStatus.BadRequest) {
    const description = text(body.error_description) ?? text(body.error) ?? 'no reason given';
    return new PairingError(PairingFailure.Refused, `The provider refused to register ${clientName}: ${description}.`);
  }
  return new PairingError(
    PairingFailure.NotAProvider,
    `The provider answered ${response.status} when asked to register ${clientName}.`,
  );
}

/**
 * Reads a JSON object body.
 *
 * @param response - The response.
 * @returns Its body, or an empty object when it is not a JSON object.
 */
async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

/**
 * Tells whether a parsed JSON value is an object.
 *
 * @param value - The value.
 * @returns Whether it is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Array.isArray(value) === false;
}

/**
 * Reads a string member of a provider's answer.
 *
 * @param value - The member.
 * @returns The string, or null when it is missing, empty or not a string.
 */
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Reads an endpoint out of a discovery document.
 *
 * @param value - The member.
 * @returns The URL, or null when it is missing or isn't one.
 */
function endpoint(value: unknown): string | null {
  const url = text(value);
  return url !== null && URL.canParse(url) ? url : null;
}
