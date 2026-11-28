import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

// A stand-in OIDC provider on a loopback port, which is also what makes it a "private host" to
// better-auth, as a LAN heautou is. It serves discovery, an authorize step the test plays as the
// browser (answers a redirect with a code), a token endpoint that checks the Basic client secret and
// the PKCE verifier, a JWKS and an id token signed with it, and userinfo.

export const OIDC_CLIENT_ID = 'spike-client';
export const OIDC_CLIENT_SECRET = 'spike-secret';

/** Who the provider signs in, as its claims. */
export interface FakeUser {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface FakeOidc {
  issuer: string;
  /** Who the next authorize step signs in. */
  user: FakeUser;
  /** What each token request was refused for, for a test to read when a sign-in fails. */
  tokenRefusals: string[];
  close(): Promise<void>;
}

interface PendingCode {
  redirectUri: string;
  codeChallenge: string | null;
  user: FakeUser;
}

/**
 * Starts the provider.
 *
 * @returns The provider, listening on 127.0.0.1.
 */
export async function startFakeOidc(): Promise<FakeOidc> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, FakeUser>();

  const server = createServer((req, res) => {
    route(req, res).catch((error: unknown) => send(res, 500, { error: String(error) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${port}`;

  const oidc: FakeOidc = {
    issuer,
    user: { sub: 'user-1', email: 'owner@example.com', emailVerified: true, name: 'Owner' },
    tokenRefusals: [],
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', issuer);
    if (url.pathname === '/.well-known/openid-configuration') {
      send(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        userinfo_endpoint: `${issuer}/userinfo`,
        registration_endpoint: `${issuer}/register`,
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
      });
      return;
    }
    if (url.pathname === '/jwks') {
      send(res, 200, { keys: [jwk] });
      return;
    }
    if (url.pathname === '/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      const code = randomUUID();
      codes.set(code, { redirectUri, codeChallenge: url.searchParams.get('code_challenge'), user: oidc.user });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      await token(req, res);
      return;
    }
    if (url.pathname === '/userinfo') {
      const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
      const user = accessTokens.get(bearer);
      if (user === undefined) {
        send(res, 401, { error: 'invalid_token' });
        return;
      }
      send(res, 200, claims(user));
      return;
    }
    send(res, 404, {});
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    const expectedBasic = `Basic ${Buffer.from(`${OIDC_CLIENT_ID}:${OIDC_CLIENT_SECRET}`).toString('base64')}`;
    const refuse = (why: string) => {
      oidc.tokenRefusals.push(why);
      send(res, 400, { error: 'invalid_grant', error_description: why });
    };
    if (req.headers.authorization !== expectedBasic) {
      refuse('client authentication failed');
      return;
    }
    const pending = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    if (pending === undefined) {
      refuse('unknown code');
      return;
    }
    if (form.get('redirect_uri') !== pending.redirectUri) {
      refuse('redirect_uri does not match');
      return;
    }
    if (pending.codeChallenge !== null) {
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (challenge !== pending.codeChallenge) {
        refuse('PKCE verifier does not match');
        return;
      }
    }
    const accessToken = randomUUID();
    accessTokens.set(accessToken, pending.user);
    const idToken = await new SignJWT(claims(pending.user))
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience(OIDC_CLIENT_ID)
      .setSubject(pending.user.sub)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    send(res, 200, { access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: idToken });
  }

  return oidc;
}

function claims(user: FakeUser): Record<string, unknown> {
  return {
    sub: user.sub,
    email: user.email,
    email_verified: user.emailVerified,
    ...(user.name === undefined ? {} : { name: user.name }),
  };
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
