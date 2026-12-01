import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PairingFailure } from '@cubicecho/better-auth-oidc-pairing';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import * as dbSchema from '@ethos/db/schema';
import { eq } from 'drizzle-orm';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAdmin, isSetupWindowOpen, mayChangeSignIn, openSetupWindow } from '../../auth/admin.ts';
import type { Auth } from '../../auth/better-auth.ts';
import { MS_PER_MINUTE } from '../../core/consts.ts';
import { SIGN_IN_DEFAULTS } from '../../core/defaults.ts';
import { createApp } from '../../http/app.ts';
import { SSO_CALLBACK_PATH, ssoSignInPath } from '../../http/sso.ts';
import { DEVICE_CODE_GRANT, forgetDeviceClientCheck } from '../../sso/device-client.ts';
import { SETUP_WINDOW_CLOSED, SsoSource } from '../../sso/resolvers.ts';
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
import {
  CLIENT_ID,
  DEVICE_ID,
  DEVICE_REGISTRATION_TOKEN,
  type FakeProvider,
  REGISTRATION_TOKEN,
  SETUP_TOKEN,
  startFakeProvider,
} from './fake-provider.ts';

// Pairing with a provider by pasting a setup URL, through the app's GraphQL and
// the pairing plugin, against a stand-in for heautou's Dynamic Client
// Registration, and the device client Ethos registers beside its own.

const SETUP = `query {
  ssoSetup { canPair maxProviders setupWindowEndsAt providers { providerId name source issuer redirectUri } }
}`;
const PAIR = 'mutation ($url: String!) { pairSso(setupUrl: $url) { canPair providers { providerId name source } } }';
const UNPAIR = 'mutation ($id: String!) { unpairSso(providerId: $id) { providers { providerId } } }';
const CONFIG = '{ authConfig { ssoProviders { providerId name signInPath signInUrl deviceClientId } } }';
const DEVICE_CONFIG = '{ authConfig { ssoProviders { providerId deviceClientId } } }';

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
  forgetDeviceClientCheck();
  await resetTestDb(db);
  provider = await startFakeProvider();
  // createApp builds the routes before it listens, and SERVER_URL has to name the port it ends up on.
  const outer = express();
  appServer = await new Promise<Server>((resolve) => {
    const listening = outer.listen(0, '127.0.0.1', () => resolve(listening));
  });
  appUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
  // The redirect URI and client_uri registered with the provider come from SERVER_URL; the login page from APP_URL.
  vi.stubEnv('APP_URL', appUrl);
  vi.stubEnv('SERVER_URL', appUrl);
  auth = createTestAuth(db).auth;
  outer.use(await createApp({ db, auth, limiter: createRateLimiter() }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  appServer.closeAllConnections();
  await new Promise<void>((resolve) => appServer.close(() => resolve()));
  await provider.close();
});

/**
 * Makes a client signed in as a user, with a real session, which is what the pairing plugin reads the caller from.
 *
 * @param [userId] - Who is calling. Nobody by default.
 * @param [as] - The auth instance. The suite's by default.
 * @returns The client.
 */
async function client(userId: string | null = null, as = auth) {
  const token = userId === null ? undefined : await createSessionToken(as, userId);
  const headers = new Headers(token === undefined ? {} : { authorization: `Bearer ${token}` });
  return createClient(db, userId, { auth: as, headers });
}

/**
 * Runs an operation, expecting one error.
 *
 * @param operation - The operation.
 * @param variables - Its variables.
 * @param [userId] - Who is calling.
 * @param [as] - The auth instance.
 * @returns The error's message beside its extensions.
 */
async function errorOf(operation: string, variables: Record<string, unknown>, userId: string | null = null, as = auth) {
  const result = await (await client(userId, as)).run(operation, variables);
  expect(result.errors).toHaveLength(1);
  const [error] = result.errors ?? [];
  return { message: error?.message, ...error?.extensions };
}

/**
 * Pairs, expecting one error.
 *
 * @param url - The setup URL.
 * @param [userId] - Who is calling.
 * @param [as] - The auth instance.
 * @returns The error.
 */
function pairError(url: string, userId: string | null = null, as = auth) {
  return errorOf(PAIR, { url }, userId, as);
}

/**
 * Lists the providers `ssoSetup` answers with.
 *
 * @param [userId] - Who asks.
 * @returns The providers.
 */
async function providers(userId: string | null = null) {
  return (await (await client(userId)).expectOk(SETUP)).ssoSetup.providers;
}

/**
 * Reads the device client each provider tells device apps about.
 *
 * @returns The ids, by provider.
 */
async function deviceClients(): Promise<Record<string, string | null>> {
  const { ssoProviders } = (await (await client()).expectOk(DEVICE_CONFIG)).authConfig;
  return Object.fromEntries(
    ssoProviders.map((each: { providerId: string; deviceClientId: string | null }) => [
      each.providerId,
      each.deviceClientId,
    ]),
  );
}

/**
 * Builds an auth instance whose server started longer ago than the setup window lasts.
 *
 * @returns The instance.
 */
function lateAuth(): Auth {
  const startedAt = new Date(Date.now() - (SIGN_IN_DEFAULTS.ssoSetupWindowMinutes + 1) * MS_PER_MINUTE);
  return createTestAuth(db, { startedAt }).auth;
}

/**
 * Creates the instance's admin, as the first account better-auth creates would be.
 *
 * @param email - Their address.
 * @returns Their id.
 */
async function makeAdmin(email: string): Promise<string> {
  const id = await createUser(db, email);
  await db.update(dbSchema.users).set({ isAdmin: true }).where(eq(dbSchema.users.id, id));
  return id;
}

/**
 * Reads the device client rows.
 *
 * @returns Every row.
 */
function deviceRows(): Promise<dbSchema.SsoDeviceClient[]> {
  return db.select().from(dbSchema.ssoDeviceClients);
}

describe('pairSso', () => {
  it('registers Ethos and puts the button on the login page without a restart', async () => {
    expect((await (await client()).expectOk(CONFIG)).authConfig.ssoProviders).toEqual([]);
    expect((await (await client()).expectOk(SETUP)).ssoSetup).toMatchObject({
      providers: [],
      canPair: true,
      maxProviders: SIGN_IN_DEFAULTS.oidcMaxProviders,
    });

    const data = await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(data.pairSso).toEqual({
      canPair: true,
      providers: [{ providerId: 'heautou', name: 'heautou', source: SsoSource.Paired }],
    });

    expect(provider.registrations).toHaveLength(1);
    const [registration] = provider.registrations;
    expect(registration?.authorization).toBe(`Bearer ${SETUP_TOKEN}`);
    // client_uri is what heautou finds Ethos's protected-resource metadata under.
    expect(registration?.body).toEqual({
      client_name: 'Ethos',
      client_uri: appUrl,
      redirect_uris: [`${appUrl}${SSO_CALLBACK_PATH}/heautou`],
      token_endpoint_auth_method: 'client_secret_basic',
      grant_types: ['authorization_code'],
      response_types: ['code'],
    });
    expect(await providers()).toEqual([
      {
        providerId: 'heautou',
        name: 'heautou',
        source: SsoSource.Paired,
        issuer: provider.issuer,
        redirectUri: `${appUrl}${SSO_CALLBACK_PATH}/heautou`,
      },
    ]);
    expect((await (await client()).expectOk(CONFIG)).authConfig.ssoProviders).toEqual([
      {
        providerId: 'heautou',
        name: 'heautou',
        signInPath: ssoSignInPath('heautou'),
        signInUrl: `${appUrl}${ssoSignInPath('heautou')}`,
        deviceClientId: null,
      },
    ]);
    expect(await deviceRows()).toEqual([]);

    // The running server's sign-in now goes to the provider, as the new client.
    const start = await fetch(`${appUrl}${ssoSignInPath('heautou')}`, { redirect: 'manual' });
    expect(start.status).toBe(HttpStatus.Found);
    const authorize = new URL(start.headers.get('location') ?? '');
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${provider.issuer}/auth`);
    expect(authorize.searchParams.get('client_id')).toBe(CLIENT_ID);
  });

  it('says a used or expired setup URL is spent, and keeps nothing', async () => {
    const error = await pairError(provider.setupUrl('iat-used'));
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Expired });
    expect(error.message).toMatch(/new one/);
    expect(await providers()).toEqual([]);
  });

  it('passes on why the provider refused the registration', async () => {
    provider.answer = 'badRedirect';
    const error = await pairError(provider.setupUrl());
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Refused });
    expect(error.message).toMatch(/redirect_uris must use https/);
  });

  it('says when the provider is rate limiting', async () => {
    provider.answer = 'rateLimited';
    expect(await pairError(provider.setupUrl())).toMatchObject({
      code: ErrorCode.TooManyRequests,
      reason: PairingFailure.RateLimited,
    });
  });

  it('refuses a discovery document that names another issuer, before sending the token', async () => {
    provider.claimedIssuer = 'https://evil.example.com/oidc';
    expect(await pairError(provider.setupUrl())).toMatchObject({
      code: ErrorCode.BadUserInput,
      reason: PairingFailure.NotAProvider,
    });
    expect(provider.registrations).toHaveLength(0);
  });

  it('says when nothing answers at the URL', async () => {
    expect(await pairError('http://127.0.0.1:1/oidc#setup=abc')).toMatchObject({
      reason: PairingFailure.NotAProvider,
    });
  });

  it('says when the provider cannot pair, and refuses an empty URL', async () => {
    provider.canRegister = false;
    expect(await pairError(provider.setupUrl())).toMatchObject({ reason: PairingFailure.NoRegistration });
    expect(await pairError('  ')).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.BadUrl });
  });

  it('will not pair the same issuer twice', async () => {
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(await pairError(provider.setupUrl(undefined, 'again'))).toMatchObject({
      code: ErrorCode.Conflict,
      reason: 'ALREADY_PAIRED',
    });
    expect(provider.registrations).toHaveLength(1);
  });

  it('pairs a second provider beside the first, and the login page offers both', async () => {
    const second = await startFakeProvider();
    try {
      await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
      const data = await (await client()).expectOk(PAIR, { url: second.setupUrl(undefined, 'keycloak') });
      expect(data.pairSso.providers.map((each: { providerId: string }) => each.providerId).sort()).toEqual([
        'heautou',
        'keycloak',
      ]);
      const { ssoProviders: offered } = (await (await client()).expectOk(CONFIG)).authConfig;
      expect(offered).toHaveLength(2);
      expect(offered).toContainEqual(
        expect.objectContaining({ providerId: 'keycloak', name: 'keycloak', signInPath: ssoSignInPath('keycloak') }),
      );
    } finally {
      await second.close();
    }
  });

  it(`refuses a provider past the limit of ${SIGN_IN_DEFAULTS.oidcMaxProviders}`, async () => {
    const others = await Promise.all(
      Array.from({ length: SIGN_IN_DEFAULTS.oidcMaxProviders - 1 }, () => startFakeProvider()),
    );
    try {
      for (const [index, each] of [provider, ...others].entries()) {
        await (await client()).expectOk(PAIR, { url: each.setupUrl(undefined, `provider-${index}`) });
      }
      // Refused before anything is asked of the provider, so nothing has to answer at this one.
      expect(await pairError('http://127.0.0.1:1/oidc#setup=abc')).toMatchObject({
        code: ErrorCode.Conflict,
        reason: 'TOO_MANY_PROVIDERS',
      });
      expect(await providers()).toHaveLength(SIGN_IN_DEFAULTS.oidcMaxProviders);
    } finally {
      await Promise.all(others.map((each) => each.close()));
    }
  });
});

describe('the device client', () => {
  it('is registered with the same token when the provider offers the device flow', async () => {
    provider.hasDeviceFlow = true;
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(provider.registrations).toHaveLength(2);
    expect(provider.registrations[1]?.authorization).toBe(`Bearer ${SETUP_TOKEN}`);
    expect(provider.registrations[1]?.body).toEqual({
      client_name: 'Ethos devices',
      client_uri: appUrl,
      redirect_uris: [],
      token_endpoint_auth_method: 'none',
      grant_types: [DEVICE_CODE_GRANT, 'refresh_token'],
      response_types: [],
    });
    expect(await deviceRows()).toEqual([
      expect.objectContaining({
        providerId: 'heautou',
        clientId: DEVICE_ID,
        registrationAccessToken: DEVICE_REGISTRATION_TOKEN,
        registrationClientUri: `${provider.issuer}/reg/${DEVICE_ID}`,
      }),
    ]);
  });

  it('is told to device apps only once the provider has turned its device flow on', async () => {
    provider.hasDeviceFlow = true;
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(await deviceClients()).toEqual({ heautou: null });

    provider.isDeviceFlowOn = true;
    // The answer is remembered for a while, so reading again does not ask.
    expect(await deviceClients()).toEqual({ heautou: null });
    expect(provider.deviceReads).toBe(1);
    forgetDeviceClientCheck();
    expect(await deviceClients()).toEqual({ heautou: DEVICE_ID });

    // The provider's admin turned it off, which removed it.
    provider.hasDeviceClient = false;
    forgetDeviceClientCheck();
    expect(await deviceClients()).toEqual({ heautou: null });
  });

  it('is told per provider, each its own', async () => {
    const second = await startFakeProvider();
    try {
      provider.hasDeviceFlow = true;
      provider.isDeviceFlowOn = true;
      await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
      await (await client()).expectOk(PAIR, { url: second.setupUrl(undefined, 'keycloak') });
      expect(await deviceClients()).toEqual({ heautou: DEVICE_ID, keycloak: null });
    } finally {
      await second.close();
    }
  });

  it('gives way to OIDC_DEVICE_CLIENT_ID while the environment names no provider', async () => {
    provider.hasDeviceFlow = true;
    provider.isDeviceFlowOn = true;
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    vi.stubEnv('OIDC_DEVICE_CLIENT_ID', 'home-assistant');
    expect(await deviceClients()).toEqual({ heautou: 'home-assistant' });
  });

  it('is not asked for when the provider has no device flow', async () => {
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(provider.registrations).toHaveLength(1);
    expect(await deviceClients()).toEqual({ heautou: null });
  });

  it('does not stop pairing when the provider allows the token once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    provider.hasDeviceFlow = true;
    provider.allowsDeviceClient = false;
    const data = await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(data.pairSso.providers).toEqual([{ providerId: 'heautou', name: 'heautou', source: SsoSource.Paired }]);
    expect(await deviceRows()).toEqual([]);
  });

  it('is deleted at the provider, and forgotten, on unpairing', async () => {
    provider.hasDeviceFlow = true;
    const admin = await makeAdmin('admin@example.com');
    await (await client(admin)).expectOk(PAIR, { url: provider.setupUrl() });
    await (await client(admin)).expectOk(UNPAIR, { id: 'heautou' });
    expect(provider.deletions).toEqual([`Bearer ${REGISTRATION_TOKEN}`, `Bearer ${DEVICE_REGISTRATION_TOKEN}`]);
    expect(provider.hasDeviceClient).toBe(false);
    expect(await deviceRows()).toEqual([]);
  });
});

describe('who may pair', () => {
  it('is anyone while there are no accounts and the setup window is open', async () => {
    const { ssoSetup } = await (await client()).expectOk(SETUP);
    expect(ssoSetup.canPair).toBe(true);
    expect(new Date(ssoSetup.setupWindowEndsAt).getTime()).toBe(auth.setupWindow.endsAt.getTime());
  });

  it('is nobody signed out once the setup window has closed, and says what to do instead', async () => {
    const late = lateAuth();
    const { ssoSetup } = await (await client(null, late)).expectOk(SETUP);
    expect(ssoSetup.canPair).toBe(false);
    expect(new Date(ssoSetup.setupWindowEndsAt).getTime()).toBe(late.setupWindow.endsAt.getTime());

    const error = await pairError(provider.setupUrl(), null, late);
    expect(error).toMatchObject({ code: ErrorCode.Forbidden, reason: SETUP_WINDOW_CLOSED });
    expect(error.message).toMatch(/Restart the server/);
    expect(error.message).toMatch(/Settings/);
    expect(provider.registrations).toHaveLength(0);
  });

  it('is only the admin once anyone has an account, at any time', async () => {
    const admin = await makeAdmin('admin@example.com');
    const member = await createUser(db, 'member@example.com');

    const signedOut = (await (await client()).expectOk(SETUP)).ssoSetup;
    expect(signedOut).toMatchObject({ canPair: false, setupWindowEndsAt: null });
    expect((await (await client(member)).expectOk(SETUP)).ssoSetup.canPair).toBe(false);
    expect((await (await client(admin)).expectOk(SETUP)).ssoSetup.canPair).toBe(true);

    const refusal = await pairError(provider.setupUrl());
    expect(refusal).toMatchObject({ code: ErrorCode.Forbidden, reason: 'NOT_ALLOWED_TO_PAIR' });
    expect(refusal.message).toMatch(/Only the admin/);
    expect(await pairError(provider.setupUrl(), member)).toMatchObject({ code: ErrorCode.Forbidden });
    expect(provider.registrations).toHaveLength(0);

    // The window is only for an instance with no accounts: the admin pairs long after it closed.
    await (await client(admin, lateAuth())).expectOk(PAIR, { url: provider.setupUrl() });
    expect(await providers(admin)).toMatchObject([{ source: SsoSource.Paired, issuer: provider.issuer }]);
    expect(await providers()).toMatchObject([{ issuer: null }]);
  });

  it('opens the window for the configured minutes from the start', async () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const window = openSetupWindow(startedAt);
    const minutes = SIGN_IN_DEFAULTS.ssoSetupWindowMinutes;
    expect(window.endsAt.getTime() - startedAt.getTime()).toBe(minutes * MS_PER_MINUTE);
    expect(isSetupWindowOpen(window, new Date(window.endsAt.getTime() - 1))).toBe(true);
    expect(isSetupWindowOpen(window, window.endsAt)).toBe(false);
    expect(await mayChangeSignIn(db, null, window, startedAt)).toBe(true);
    expect(await mayChangeSignIn(db, null, window, window.endsAt)).toBe(false);
  });

  const TEST_SOURCE = { method: 'test' };

  it('makes the first account better-auth creates the admin, and no other', async () => {
    const internal = (await auth.$context).internalAdapter;
    const first = await internal.createUser(
      { email: 'first@example.com', name: 'first', emailVerified: true },
      TEST_SOURCE,
    );
    const second = await internal.createUser(
      { email: 'second@example.com', name: 'second', emailVerified: true },
      TEST_SOURCE,
    );
    expect(await isAdmin(db, first.id)).toBe(true);
    expect(await isAdmin(db, second.id)).toBe(false);
  });
});

describe('unpairSso', () => {
  it('deletes the client at the provider and takes the button away', async () => {
    const admin = await makeAdmin('admin@example.com');
    await (await client(admin)).expectOk(PAIR, { url: provider.setupUrl() });

    const data = await (await client(admin)).expectOk(UNPAIR, { id: 'heautou' });
    expect(data.unpairSso).toEqual({ providers: [] });
    expect(provider.deletions).toEqual([`Bearer ${REGISTRATION_TOKEN}`]);
    expect((await (await client(admin)).expectOk(CONFIG)).authConfig.ssoProviders).toEqual([]);

    // With nothing paired, the sign-in route sends the browser back to the login page.
    const start = await fetch(`${appUrl}${ssoSignInPath('heautou')}`, { redirect: 'manual' });
    const location = new URL(start.headers.get('location') ?? '');
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('error')).toBeTruthy();
  });

  it('removes only the provider it names', async () => {
    const second = await startFakeProvider();
    try {
      const admin = await makeAdmin('admin@example.com');
      await (await client(admin)).expectOk(PAIR, { url: provider.setupUrl() });
      await (await client(admin)).expectOk(PAIR, { url: second.setupUrl(undefined, 'keycloak') });
      const data = await (await client(admin)).expectOk(UNPAIR, { id: 'keycloak' });
      expect(data.unpairSso).toEqual({ providers: [{ providerId: 'heautou' }] });
      expect(provider.deletions).toEqual([]);
      expect(second.deletions).toHaveLength(1);
    } finally {
      await second.close();
    }
  });

  it('answers NOT_FOUND for an id no provider has', async () => {
    const admin = await makeAdmin('admin@example.com');
    expect(await errorOf(UNPAIR, { id: 'nothing' }, admin)).toMatchObject({
      code: ErrorCode.NotFound,
      reason: 'NO_SUCH_PROVIDER',
    });
  });

  it('counts a client the provider already removed as gone', async () => {
    const admin = await makeAdmin('admin@example.com');
    await (await client(admin)).expectOk(PAIR, { url: provider.setupUrl() });
    provider.deleteStatus = 401;
    await (await client(admin)).expectOk(UNPAIR, { id: 'heautou' });
    expect(await providers(admin)).toEqual([]);
  });

  it('forgets the pairing even when the provider will not delete the client', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const admin = await makeAdmin('admin@example.com');
    await (await client(admin)).expectOk(PAIR, { url: provider.setupUrl() });
    provider.deleteStatus = 500;
    await (await client(admin)).expectOk(UNPAIR, { id: 'heautou' });
    expect(await providers(admin)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[sso]'));
  });

  it('is the admin’s once anyone has an account', async () => {
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    await makeAdmin('admin@example.com');
    const member = await createUser(db, 'member@example.com');
    expect(await errorOf(UNPAIR, { id: 'heautou' }, member)).toMatchObject({ code: ErrorCode.Forbidden });
    expect(await providers()).toHaveLength(1);
  });
});

describe('a provider set in the environment', () => {
  // The row the plugin writes for OIDC_ISSUER (http/sso.test.ts signs in through one). Written straight in here,
  // so the instance under test is one that leaves the row alone, as any instance but index.ts's does.
  beforeEach(async () => {
    await db.insert(dbSchema.ssoProviders).values({
      providerId: 'oidc',
      issuer: 'https://env.example.com/oidc',
      domain: 'env.example.com',
      name: 'Company SSO',
      source: 'env',
      oidcConfig: JSON.stringify({ clientId: 'app', clientSecret: 'secret' }),
    });
  });

  it('is listed, and offered on the login page with OIDC_DEVICE_CLIENT_ID as its device client', async () => {
    vi.stubEnv('OIDC_DEVICE_CLIENT_ID', 'home-assistant');
    expect(await providers()).toEqual([
      expect.objectContaining({ providerId: 'oidc', name: 'Company SSO', source: SsoSource.Env }),
    ]);
    expect((await (await client()).expectOk(CONFIG)).authConfig.ssoProviders).toEqual([
      {
        providerId: 'oidc',
        name: 'Company SSO',
        signInPath: ssoSignInPath('oidc'),
        signInUrl: `${appUrl}${ssoSignInPath('oidc')}`,
        deviceClientId: 'home-assistant',
      },
    ]);
  });

  it('cannot be unpaired from the app', async () => {
    const admin = await makeAdmin('admin@example.com');
    expect(await errorOf(UNPAIR, { id: 'oidc' }, admin)).toMatchObject({
      code: ErrorCode.Forbidden,
      reason: 'SET_BY_ENVIRONMENT',
    });
    expect(await providers(admin)).toHaveLength(1);
  });

  it('leaves room for the paired providers beside it, which keep their own device clients', async () => {
    vi.stubEnv('OIDC_DEVICE_CLIENT_ID', 'home-assistant');
    provider.hasDeviceFlow = true;
    provider.isDeviceFlowOn = true;
    await (await client()).expectOk(PAIR, { url: provider.setupUrl() });
    expect(await providers()).toHaveLength(2);
    expect(await deviceClients()).toEqual({ oidc: 'home-assistant', heautou: DEVICE_ID });
  });
});
