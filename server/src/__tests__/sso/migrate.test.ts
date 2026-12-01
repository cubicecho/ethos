import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { HttpStatus } from '@cubicecho/server-kit/http';
import { accounts, oidcSettings, ssoDeviceClients, ssoProviders } from '@ethos/db/schema';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OIDC_PROVIDER_ID } from '../../core/config.ts';
import { createApp } from '../../http/app.ts';
import { SSO_CALLBACK_PATH, ssoSignInPath } from '../../http/sso.ts';
import { forgetDeviceClientCheck } from '../../sso/device-client.ts';
import { movePairing, PairingMove } from '../../sso/migrate.ts';
import {
  closeTestDb,
  createClient,
  createTestAuth,
  createTestDb,
  createUser,
  resetTestDb,
  type TestDb,
} from '../helpers.ts';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  DEVICE_ID,
  DEVICE_REGISTRATION_TOKEN,
  type FakeProvider,
  REGISTRATION_TOKEN,
  startFakeProvider,
} from './fake-provider.ts';

// Moving a pairing kept the old way (`oidc_settings`, signed in through
// genericOAuth on /api/auth/callback/oidc) to the pairing plugin's providers,
// with the device client registered beside it and the accounts that signed in
// through it.

/** Where the instance is reached: SERVER_URL, which the old callback was registered on and the new one is. */
const SERVER = 'http://nas.lan:3000';
/** An instance whose environment names no provider. */
const NO_ENV = { hasEnvProvider: false };

let db: TestDb;
let provider: FakeProvider;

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
  vi.stubEnv('SERVER_URL', SERVER);
  provider.redirectUris = [`${SERVER}/api/auth/callback/oidc`];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await provider.close();
});

/**
 * Writes a pairing the way the old pairing did.
 *
 * @param [options] - What to change: its registration access token, its name, and whether it has a device client.
 */
async function seedPairing({
  registrationAccessToken = REGISTRATION_TOKEN as string | null,
  name = 'heautou',
  withDevice = false,
} = {}): Promise<void> {
  if (withDevice) {
    provider.hasDeviceClient = true;
  }
  await db.insert(oidcSettings).values({
    issuer: provider.issuer,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    clientAuth: 'client_secret_basic',
    name,
    registrationAccessToken,
    registrationClientUri: `${provider.issuer}/reg/${CLIENT_ID}`,
    ...(withDevice
      ? {
          deviceClientId: DEVICE_ID,
          deviceRegistrationAccessToken: DEVICE_REGISTRATION_TOKEN,
          deviceRegistrationClientUri: `${provider.issuer}/reg/${DEVICE_ID}`,
        }
      : {}),
  });
}

describe('movePairing', () => {
  it('does nothing without a pairing', async () => {
    expect(await movePairing(db, NO_ENV)).toEqual({ move: PairingMove.None });
  });

  it('moves the client to the new callback on SERVER_URL, and keeps the provider', async () => {
    await seedPairing();
    expect(await movePairing(db, NO_ENV)).toEqual({ move: PairingMove.Moved, providerId: 'heautou' });
    expect(provider.redirectUris).toEqual([`${SERVER}${SSO_CALLBACK_PATH}/heautou`]);
    expect(await db.select().from(oidcSettings)).toEqual([]);
    expect(await db.select().from(ssoProviders)).toEqual([
      expect.objectContaining({
        providerId: 'heautou',
        issuer: provider.issuer,
        name: 'heautou',
        source: 'paired',
        registrationAccessToken: REGISTRATION_TOKEN,
        userId: null,
      }),
    ]);
    expect(await db.select().from(ssoDeviceClients)).toEqual([]);
  });

  it('carries the device client over, and device apps are told about it as before', async () => {
    await seedPairing({ withDevice: true });
    provider.isDeviceFlowOn = true;
    await movePairing(db, NO_ENV);
    expect(await db.select().from(ssoDeviceClients)).toEqual([
      expect.objectContaining({
        providerId: 'heautou',
        clientId: DEVICE_ID,
        registrationAccessToken: DEVICE_REGISTRATION_TOKEN,
        registrationClientUri: `${provider.issuer}/reg/${DEVICE_ID}`,
      }),
    ]);
    const auth = createTestAuth(db).auth;
    const config = await createClient(db, null, { auth }).expectOk(
      '{ authConfig { ssoProviders { providerId deviceClientId } } }',
    );
    expect(config.authConfig.ssoProviders).toEqual([{ providerId: 'heautou', deviceClientId: DEVICE_ID }]);
  });

  it("moves the accounts that signed in through the pairing to its new id, so device apps' tokens still map", async () => {
    const ada = await createUser(db, 'ada@example.com');
    await db.insert(accounts).values({ userId: ada, providerId: OIDC_PROVIDER_ID, accountId: 'sub-ada' });
    await seedPairing();
    await movePairing(db, NO_ENV);
    expect(await db.select().from(accounts)).toEqual([
      expect.objectContaining({ userId: ada, providerId: 'heautou', accountId: 'sub-ada' }),
    ]);
  });

  it("leaves the accounts under `oidc` when the environment names a provider, which they may be the environment's", async () => {
    const ada = await createUser(db, 'ada@example.com');
    await db.insert(accounts).values({ userId: ada, providerId: OIDC_PROVIDER_ID, accountId: 'sub-ada' });
    await seedPairing();
    await movePairing(db, { hasEnvProvider: true });
    expect(await db.select().from(accounts)).toEqual([expect.objectContaining({ providerId: OIDC_PROVIDER_ID })]);
  });

  it('leaves a moved provider signing in on an instance built after it', async () => {
    const outer = express();
    const server = await new Promise<Server>((resolve) => {
      const listening = outer.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const appUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv('APP_URL', appUrl);
    vi.stubEnv('SERVER_URL', appUrl);
    provider.redirectUris = [`${appUrl}/api/auth/callback/oidc`];
    await seedPairing();
    await movePairing(db, NO_ENV);
    outer.use(await createApp({ db, auth: createTestAuth(db).auth, limiter: createRateLimiter() }));
    try {
      const start = await fetch(`${appUrl}${ssoSignInPath('heautou')}`, { redirect: 'manual' });
      expect(start.status).toBe(HttpStatus.Found);
      // The authorize step accepts only a registered client and redirect URI.
      expect(provider.authorize(start.headers.get('location') ?? '').redirectUri).toBe(
        `${appUrl}${SSO_CALLBACK_PATH}/heautou`,
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('drops a pairing the provider no longer lets the instance change, to be paired again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await seedPairing({ registrationAccessToken: 'rat-stale', withDevice: true });
    const result = await movePairing(db, NO_ENV);
    expect(result).toMatchObject({ move: PairingMove.Dropped, reason: expect.stringMatching(/paired again/) });
    expect(await db.select().from(oidcSettings)).toEqual([]);
    expect(await db.select().from(ssoProviders)).toEqual([]);
    expect(await db.select().from(ssoDeviceClients)).toEqual([]);
    // Nothing points at the device client any more, so it goes at the provider too.
    expect(provider.deletions).toEqual([`Bearer ${DEVICE_REGISTRATION_TOKEN}`]);
  });

  it('keeps the pairing for the next start when the provider cannot be reached', async () => {
    await seedPairing({ withDevice: true });
    await provider.close();
    const result = await movePairing(db, { hasEnvProvider: false, providerTimeoutMs: 1000 });
    expect(result.move).toBe(PairingMove.Deferred);
    expect(await db.select().from(oidcSettings)).toHaveLength(1);
    expect(await db.select().from(ssoProviders)).toEqual([]);
    expect(await db.select().from(ssoDeviceClients)).toEqual([]);
    // afterEach closes it again.
    provider = await startFakeProvider();
  });

  it("keeps both when the environment names a provider too, never taking the environment's id", async () => {
    // Named so its id would be the environment's, had providerIdFor not kept that one back.
    await seedPairing({ name: 'OIDC' });
    const { move, providerId } = await movePairing(db, { hasEnvProvider: true });
    expect(move).toBe(PairingMove.Moved);
    expect(providerId).not.toBe(OIDC_PROVIDER_ID);
    const pinned = {
      issuer: 'https://env.example.com/oidc',
      clientId: 'env-client',
      clientSecret: 'env-secret',
      clientAuth: 'client_secret_basic',
      name: 'Corp',
    } as const;
    const auth = createTestAuth(db, { pinned }).auth;
    const { providers } = await auth.api.listOidcProviders({ headers: new Headers() });
    expect(providers.map((each) => [each.providerId, each.source]).sort()).toEqual(
      [
        [OIDC_PROVIDER_ID, 'env'],
        [providerId, 'paired'],
      ].sort(),
    );
  });
});
