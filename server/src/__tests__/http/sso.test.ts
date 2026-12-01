import { mkdtemp, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import * as dbSchema from '@ethos/db/schema';
import { eq } from 'drizzle-orm';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from '../../auth/better-auth.ts';
import { OIDC_PROVIDER_ID, type OidcConfig, oidcRedirectUri } from '../../core/config.ts';
import { createApp } from '../../http/app.ts';
import { SSO_CALLBACK_PATH, ssoSignInPath } from '../../http/sso.ts';
import {
  closeTestDb,
  createClient,
  createSessionToken,
  createTestAuth,
  createTestDb,
  createUser,
  resetTestDb,
  type TestDb,
} from '../helpers.ts';
import { CLIENT_ID, CLIENT_SECRET, type FakeProvider, startFakeProvider } from '../sso/fake-provider.ts';

// The whole OIDC sign-in through the real app, against a stand-in provider that
// does what heautou (oidc-provider) does: discovery, a JWKS, a code flow with a
// client secret in a Basic header, PKCE, and a signed id token. The provider is
// either paired first, through the app's GraphQL, or named by the environment
// (the `pinned` provider index.ts passes), with its redirect URI registered by hand.

const VERIFY = 'mutation ($token: String!) { verifyOneTimeToken(token: $token) { token userId } }';
const CONFIG = '{ authConfig { ssoProviders { providerId name signInPath signInUrl deviceClientId } } }';
const SETUP = '{ ssoSetup { providers { providerId name source redirectUri } } }';
const PAIR = 'mutation ($url: String!) { pairSso(setupUrl: $url) { providers { providerId source } } }';
const UNPAIR = 'mutation ($id: String!) { unpairSso(providerId: $id) { canPair } }';
const PROVIDER_ID = 'heautou';

let db: TestDb;
let provider: FakeProvider;
let auth: Auth;
let appServer: Server;
let appUrl: string;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await closeTestDb(db);
});

beforeEach(async () => {
  vi.stubEnv('OIDC_ISSUER', '');
  vi.stubEnv('OIDC_CLIENT_ID', '');
  vi.stubEnv('OIDC_DEVICE_CLIENT_ID', '');
  await resetTestDb(db);
  provider = await startFakeProvider();
  // Logged refusals are expected here; keep them out of the run's output.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await startApp();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await stopApp();
  await provider.close();
});

/**
 * Starts the app.
 *
 * @param [pinProvider] - Whether the environment names the fake provider, as OIDC_ISSUER would.
 * @param [appOrigin] - Where APP_URL says the app is. This server, by default, as in production.
 */
async function startApp(pinProvider = false, appOrigin?: string): Promise<void> {
  // createApp builds the routes before it is listening, and SERVER_URL has to name
  // the port it ends up on, so the app is mounted into an outer one.
  const outer = express();
  appServer = await new Promise<Server>((resolve) => {
    const listening = outer.listen(0, '127.0.0.1', () => resolve(listening));
  });
  appUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
  vi.stubEnv('APP_URL', appOrigin ?? appUrl);
  vi.stubEnv('SERVER_URL', appUrl);
  const pinned: OidcConfig | null = pinProvider
    ? {
        issuer: provider.issuer,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        clientAuth: 'client_secret_basic',
        name: 'Corp',
      }
    : null;
  if (pinProvider) {
    // What the operator registers by hand: the URI the server logs at boot.
    provider.redirectUris = [oidcRedirectUri()];
  }
  auth = createTestAuth(db, { pinned }).auth;
  // With a built client, so a route missing here would be answered by its SPA fallback, not a 404.
  const staticDir = await mkdtemp(join(tmpdir(), 'ethos-sso-'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Ethos</title>');
  outer.use(await createApp({ db, auth, limiter: createRateLimiter(), staticDir }));
}

/** Stops the app. */
async function stopApp(): Promise<void> {
  appServer.closeAllConnections();
  await new Promise<void>((resolve) => appServer.close(() => resolve()));
}

/**
 * Pairs a provider over HTTP, as the Settings page does.
 *
 * @param [userId] - Who pairs: the admin, or nobody while there are no accounts.
 * @param [setupUrl] - The setup URL. The fake provider's, by default.
 * @returns The providers the instance has afterwards.
 */
async function pair(
  userId: string | null = null,
  setupUrl = provider.setupUrl(),
): Promise<{ providerId: string; source: string }[]> {
  const token = userId === null ? undefined : await createSessionToken(auth, userId);
  const response = await fetch(`${appUrl}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ query: PAIR, variables: { url: setupUrl } }),
  });
  const body = (await response.json()) as {
    data?: { pairSso: { providers: { providerId: string; source: string }[] } };
    errors?: unknown;
  };
  expect(body.errors).toBeUndefined();
  return body.data?.pairSso.providers ?? [];
}

/**
 * Makes an account the admin, as the first account better-auth creates would be.
 *
 * @param email - Their address.
 * @returns Their id.
 */
async function createAdmin(email: string): Promise<string> {
  const id = await createUser(db, email);
  await db.update(dbSchema.users).set({ isAdmin: true }).where(eq(dbSchema.users.id, id));
  return id;
}

/**
 * Reads the cookies a response set, as a request's Cookie header.
 *
 * @param response - The response.
 * @returns The header value.
 */
function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

/**
 * Walks the browser through a sign-in: the start route, the provider, the callback.
 *
 * @param [tamper] - Changes the provider's redirect before the browser follows it.
 * @param [providerId] - The provider whose button was pressed.
 * @returns Where the callback sent the browser, and the callback's response.
 */
async function signIn(
  tamper?: (callback: URL) => void,
  providerId = PROVIDER_ID,
): Promise<{ location: URL; callback: Response }> {
  const start = await fetch(`${appUrl}${ssoSignInPath(providerId)}`, { redirect: 'manual' });
  expect(start.status).toBe(HttpStatus.Found);
  const authorizeUrl = start.headers.get('location') ?? '';
  expect(authorizeUrl.startsWith(`${provider.issuer}/auth?`)).toBe(true);

  const { code, state, redirectUri } = provider.authorize(authorizeUrl);
  expect(redirectUri).toBe(`${appUrl}${SSO_CALLBACK_PATH}/${providerId}`);
  const back = new URL(redirectUri);
  back.searchParams.set('code', code);
  back.searchParams.set('state', state);
  back.searchParams.set('iss', provider.issuer);
  tamper?.(back);
  const callback = await fetch(back, { redirect: 'manual', headers: { cookie: cookiesFrom(start) } });
  expect(callback.status).toBe(HttpStatus.Found);
  return { location: new URL(callback.headers.get('location') ?? ''), callback };
}

/**
 * Swaps a one-time token for a session, as the app's /auth/sso page does.
 *
 * @param token - The token from the callback's redirect.
 * @returns The GraphQL result.
 */
function verify(token: string) {
  return createClient(db, null, { auth }).run(VERIFY, { token });
}

/**
 * Asks better-auth whose a bearer session is.
 *
 * @param token - The session token.
 * @returns The user id, or undefined for no session.
 */
async function sessionUserId(token: string): Promise<string | undefined> {
  const session = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  return session?.user.id;
}

/**
 * Reads a user's name straight from the database.
 *
 * @param id - The user.
 * @returns The name, or null when it has none.
 */
async function nameOf(id: string): Promise<string | null> {
  const [user] = await db.query.users.findMany({ where: { id }, columns: { name: true } });
  return user?.name ?? null;
}

type Verified = { verifyOneTimeToken: { token: string; userId: string } };

/**
 * Signs in and spends the one-time token, as the app's /auth/sso page does.
 *
 * @param [providerId] - The provider whose button was pressed.
 * @returns The session.
 */
async function signInAndVerify(providerId = PROVIDER_ID): Promise<Verified['verifyOneTimeToken']> {
  const { location } = await signIn(undefined, providerId);
  expect(location.origin + location.pathname).toBe(`${appUrl}/auth/sso`);
  const result = await verify(location.searchParams.get('token') ?? '');
  expect(result.errors).toBeUndefined();
  return (result.data as Verified).verifyOneTimeToken;
}

describe('OIDC sign-in', () => {
  it('lands on /auth/sso with a one-time token the app swaps for a session', async () => {
    await pair();
    const { location, callback } = await signIn();
    expect(location.origin + location.pathname).toBe(`${appUrl}/auth/sso`);
    // The session goes to the app as a bearer token, never as a cookie or a header on the redirect.
    expect(callback.headers.getSetCookie().some((cookie) => cookie.includes('session_token'))).toBe(false);
    expect(callback.headers.get('set-auth-token')).toBeNull();

    const token = location.searchParams.get('token') ?? '';
    const result = await verify(token);
    expect(result.errors).toBeUndefined();
    const session = (result.data as Verified).verifyOneTimeToken;
    expect(await sessionUserId(session.token)).toBe(session.userId);
    expect(await nameOf(session.userId)).toBe('Ada');
    // The provider's `sub` is what an access token from it is mapped back through (auth/provider-tokens.ts).
    const [account] = await db.select().from(dbSchema.accounts).where(eq(dbSchema.accounts.userId, session.userId));
    expect(account).toMatchObject({ providerId: PROVIDER_ID, accountId: provider.profile.sub });

    // Spent, and a spent token is bad input, not a signed-out session.
    const again = await createClient(db, null, { auth }).expectError(VERIFY, { token });
    expect(again.code).toBe(ErrorCode.BadUserInput);
  });

  it('signs an existing account in by the address the provider vouches for', async () => {
    const existing = await createAdmin('ada@example.com');
    await pair(existing);
    expect((await signInAndVerify()).userId).toBe(existing);
  });

  it('makes a new account for another address, which is not the admin', async () => {
    const admin = await createAdmin('admin@example.com');
    await pair(admin);
    const session = await signInAndVerify();
    expect(session.userId).not.toBe(admin);
    const [row] = await db.select().from(dbSchema.users).where(eq(dbSchema.users.id, session.userId));
    expect(row?.isAdmin).toBe(false);
  });

  it('names a new account from preferred_username when the provider sends no name', async () => {
    await pair();
    // A username unlike the address's local part, so the local-part fallback cannot pass for it.
    provider.profile = { sub: 'u2', email: 'bob@example.com', preferred_username: 'bobby' };
    expect(await nameOf((await signInAndVerify()).userId)).toBe('bobby');
  });

  it("names a new account from the address's local part when the provider sends no name or username", async () => {
    await pair();
    provider.profile = { sub: 'u2', email: 'bob@example.com' };
    expect(await nameOf((await signInAndVerify()).userId)).toBe('bob');
  });

  it('sends a user with no address back to the login page', async () => {
    await pair();
    provider.profile = { sub: 'u3', name: 'No Mail' };
    const { location } = await signIn();
    expect(location.origin + location.pathname).toBe(`${appUrl}/login`);
    expect(location.searchParams.get('error')).toBeTruthy();
    expect(location.searchParams.get('token')).toBeNull();
  });

  it('refuses a callback whose state does not match', async () => {
    await pair();
    const { location } = await signIn((back) => back.searchParams.set('state', 'forged'));
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBeTruthy();
    expect(location.searchParams.get('token')).toBeNull();
  });

  it('finishes on APP_URL when the app is on another origin than the server', async () => {
    // As in development: Expo serves the app on a port of its own, and the callback is the server's.
    const expo = 'http://localhost:8081';
    await stopApp();
    await startApp(false, expo);
    await pair();
    const { location } = await signIn();
    expect(location.origin + location.pathname).toBe(`${expo}/auth/sso`);
    expect((await verify(location.searchParams.get('token') ?? '')).errors).toBeUndefined();

    const refused = await signIn((back) => back.searchParams.set('state', 'forged'));
    expect(refused.location.origin + refused.location.pathname).toBe(`${expo}/login`);
  });
});

describe("the environment's provider", () => {
  beforeEach(async () => {
    await stopApp();
    await startApp(true);
    // The plugin writes the environment's row at its first request, as index.ts makes happen at boot.
    await auth.api.listOidcProviders({ headers: new Headers() });
  });

  it('signs in through the redirect URI the operator registered', async () => {
    expect(oidcRedirectUri()).toBe(`${appUrl}/api/auth/sso/callback/${OIDC_PROVIDER_ID}`);
    const session = await signInAndVerify(OIDC_PROVIDER_ID);
    expect(await nameOf(session.userId)).toBe('Ada');
    expect(await sessionUserId(session.token)).toBe(session.userId);
    const [account] = await db.select().from(dbSchema.accounts).where(eq(dbSchema.accounts.userId, session.userId));
    expect(account).toMatchObject({ providerId: OIDC_PROVIDER_ID, accountId: provider.profile.sub });
  });

  it('is listed as ENV on the login page and in Settings, with OIDC_DEVICE_CLIENT_ID for device apps', async () => {
    vi.stubEnv('OIDC_DEVICE_CLIENT_ID', 'ethos-devices');
    const client = createClient(db, null, { auth });
    expect((await client.expectOk(CONFIG)).authConfig.ssoProviders).toEqual([
      {
        providerId: OIDC_PROVIDER_ID,
        name: 'Corp',
        signInPath: ssoSignInPath(OIDC_PROVIDER_ID),
        signInUrl: `${appUrl}${ssoSignInPath(OIDC_PROVIDER_ID)}`,
        deviceClientId: 'ethos-devices',
      },
    ]);
    expect((await client.expectOk(SETUP)).ssoSetup.providers).toEqual([
      { providerId: OIDC_PROVIDER_ID, name: 'Corp', source: 'ENV', redirectUri: oidcRedirectUri() },
    ]);
  });

  it('takes a paired provider beside it, and both sign in', async () => {
    // Another provider at another issuer: the plugin refuses to pair one issuer twice.
    const other = await startFakeProvider();
    try {
      expect(await pair(null, other.setupUrl())).toEqual(
        expect.arrayContaining([
          { providerId: OIDC_PROVIDER_ID, source: 'ENV' },
          { providerId: PROVIDER_ID, source: 'PAIRED' },
        ]),
      );
      const config = await createClient(db, null, { auth }).expectOk(CONFIG);
      const ids = config.authConfig.ssoProviders.map((one: { providerId: string }) => one.providerId);
      expect(ids.sort()).toEqual([PROVIDER_ID, OIDC_PROVIDER_ID].sort());
      expect(await nameOf((await signInAndVerify(OIDC_PROVIDER_ID)).userId)).toBe('Ada');
    } finally {
      await other.close();
    }
  });

  it('cannot be unpaired from the app', async () => {
    const result = await createClient(db, null, { auth }).run(UNPAIR, { id: OIDC_PROVIDER_ID });
    expect(result.errors?.[0]?.extensions).toMatchObject({ code: ErrorCode.Forbidden, reason: 'SET_BY_ENVIRONMENT' });
  });

  it('is removed when the environment no longer names it', async () => {
    await stopApp();
    await startApp(false);
    const data = await createClient(db, null, { auth }).expectOk(CONFIG);
    expect(data.authConfig.ssoProviders).toEqual([]);
  });
});

describe('authConfig.ssoProviders', () => {
  it('is empty without a provider', async () => {
    const data = await createClient(db, null, { auth }).expectOk(CONFIG);
    expect(data.authConfig.ssoProviders).toEqual([]);
  });

  it('names the paired provider and where to start, absolutely too', async () => {
    await pair();
    const data = await createClient(db, null, { auth }).expectOk(CONFIG);
    expect(data.authConfig.ssoProviders).toEqual([
      {
        providerId: PROVIDER_ID,
        name: 'heautou',
        signInPath: ssoSignInPath(PROVIDER_ID),
        signInUrl: `${appUrl}${ssoSignInPath(PROVIDER_ID)}`,
        deviceClientId: null,
      },
    ]);
  });
});
