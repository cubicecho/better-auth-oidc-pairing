import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// A stand-in for heautou's Dynamic Client Registration on a loopback port: discovery naming a
// registration endpoint, registration on a known initial access token (RFC 7591), and deleting the
// client on its registration access token (RFC 7592). The knobs are plain fields, set per test.

export const SETUP_TOKEN = 'iat-good';
export const CLIENT_ID = 'app-client';
export const CLIENT_SECRET = 'app-secret';
export const REGISTRATION_TOKEN = 'rat-1';

/** What the next registration answers, when the token is good. */
export type RegistrationAnswer = 'created' | 'createdPost' | 'noClientId' | 'badRedirect' | 'rateLimited' | 'teapot';

export interface FakeProvider {
  issuer: string;
  /** What discovery says the issuer is. Set it to something else to forge the document. */
  claimedIssuer: string;
  /** Whether discovery names a registration endpoint. */
  canRegister: boolean;
  /** Discovery fields to answer instead of the provider's own. */
  discoveryOverrides: Record<string, string>;
  answer: RegistrationAnswer;
  /** Each registration's body and `authorization` header. */
  registrations: { body: unknown; authorization: string | undefined }[];
  /** Each delete's `authorization` header. */
  deletions: (string | undefined)[];
  /** What deleting answers. */
  deleteStatus: number;
  /** The redirect URIs the client has, as RFC 7592 reads and updates see them. */
  redirectUris: string[];
  /** Each RFC 7592 update's body. */
  updates: unknown[];
  /** What an RFC 7592 update answers. */
  updateStatus: number;
  close(): Promise<void>;
}

/**
 * Starts a fake provider.
 *
 * @returns The provider, listening on 127.0.0.1.
 */
export async function startFakeProvider(): Promise<FakeProvider> {
  const server = createServer((req, res) => {
    handle(provider, req, res).catch(() => send(res, 500, {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${port}`;
  const provider: FakeProvider = {
    issuer,
    claimedIssuer: issuer,
    canRegister: true,
    discoveryOverrides: {},
    answer: 'created',
    registrations: [],
    deletions: [],
    deleteStatus: 204,
    redirectUris: ['https://app.example.com/api/auth/callback/oidc'],
    updates: [],
    updateStatus: 200,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return provider;
}

async function handle(provider: FakeProvider, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { issuer } = provider;
  if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
    send(res, 200, {
      issuer: provider.claimedIssuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      userinfo_endpoint: `${issuer}/userinfo`,
      ...(provider.canRegister ? { registration_endpoint: `${issuer}/register` } : {}),
      ...provider.discoveryOverrides,
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/register') {
    const body: unknown = JSON.parse(await readBody(req));
    provider.registrations.push({ body, authorization: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${SETUP_TOKEN}`) {
      send(res, 401, { error: 'invalid_token' });
      return;
    }
    const created = {
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      token_endpoint_auth_method: 'client_secret_basic',
      registration_access_token: REGISTRATION_TOKEN,
      registration_client_uri: `${issuer}/register/${CLIENT_ID}`,
    };
    const answers: Record<RegistrationAnswer, [number, unknown]> = {
      created: [201, created],
      createdPost: [201, { ...created, token_endpoint_auth_method: 'client_secret_post' }],
      noClientId: [201, { client_secret: CLIENT_SECRET }],
      badRedirect: [400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https' }],
      rateLimited: [429, {}],
      teapot: [418, {}],
    };
    const [status, answer] = answers[provider.answer];
    send(res, status, answer);
    return;
  }
  const isManaging = req.url === `/register/${CLIENT_ID}`;
  const isAuthorized = req.headers.authorization === `Bearer ${REGISTRATION_TOKEN}`;
  if (isManaging && (req.method === 'GET' || req.method === 'PUT') && isAuthorized === false) {
    send(res, 401, { error: 'invalid_token' });
    return;
  }
  const metadata = () => ({
    client_id: CLIENT_ID,
    client_name: 'test-app',
    redirect_uris: provider.redirectUris,
    token_endpoint_auth_method: 'client_secret_basic',
    grant_types: ['authorization_code'],
    response_types: ['code'],
    registration_access_token: REGISTRATION_TOKEN,
    registration_client_uri: `${issuer}/register/${CLIENT_ID}`,
  });
  if (isManaging && req.method === 'GET') {
    send(res, 200, metadata());
    return;
  }
  if (isManaging && req.method === 'PUT') {
    const body: unknown = JSON.parse(await readBody(req));
    provider.updates.push(body);
    if (provider.updateStatus !== 200) {
      send(res, provider.updateStatus, { error: 'invalid_client_metadata', error_description: 'no' });
      return;
    }
    const redirects = typeof body === 'object' && body !== null && 'redirect_uris' in body ? body.redirect_uris : [];
    provider.redirectUris = Array.isArray(redirects) ? redirects.map(String) : [];
    send(res, 200, { ...metadata(), registration_access_token: 'rat-2' });
    return;
  }
  if (req.method === 'DELETE' && req.url === `/register/${CLIENT_ID}`) {
    provider.deletions.push(req.headers.authorization);
    res.writeHead(provider.deleteStatus).end();
    return;
  }
  send(res, 404, {});
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
  }
  return body;
}
