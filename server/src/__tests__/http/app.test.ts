import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { ErrorCode, OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { version } from '../../core/config.ts';
import { createApp } from '../../http/app.ts';
import {
  closeTestDb,
  createSessionToken,
  createTestAuth,
  createTestDb,
  createUser,
  portOf,
  type TestDb,
} from '../helpers.ts';

// The app production runs, against PGlite, over a real socket. Everything else
// calls `graphql()` in-process, so this is the one place routing order and the
// Authorization header are exercised together.

const INDEX = '<!doctype html><title>Ethos</title>';
const HABITS = '{ habits { id } }';
const EMAIL = 'alice@example.com';
/** Past `HTTP_DEFAULTS.bodyLimit`, which is 1 MiB. */
const OVERSIZED_BODY_BYTES = 1_100_000;
const APP_ORIGIN = 'http://ethos.test';
const OTHER_ORIGIN = 'http://elsewhere.test';

let staticDir: string;
let server: Server;
let base: string;
let aliceId: string;
let aliceToken: string;
let db: TestDb;

beforeAll(async () => {
  staticDir = mkdtempSync(join(tmpdir(), 'ethos-app-'));
  writeFileSync(join(staticDir, 'index.html'), INDEX);
  db = await createTestDb();
  aliceId = await createUser(db, EMAIL);
  const { auth } = createTestAuth(db);
  aliceToken = await createSessionToken(auth, aliceId);
  const app = await createApp({ db, auth, staticDir, allowedOrigins: [APP_ORIGIN] });
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeTestDb(db);
  rmSync(staticDir, { recursive: true, force: true });
});

const post = (query: string, authorization?: string) =>
  fetch(`${base}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(authorization === undefined ? {} : { authorization }) },
    body: JSON.stringify({ query }),
  });

/** A GraphQL response body, shaped by the caller. */
// biome-ignore lint/suspicious/noExplicitAny: each test reads the fields its own query asked for
type AnyBody = any;

const ask = async (query: string, authorization?: string): Promise<AnyBody> =>
  (await post(query, authorization)).json();

describe('app', () => {
  it('answers /healthz ahead of the web client', async () => {
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(HttpStatus.Ok);
    expect(await response.json()).toEqual({ ok: true, version: version() });
  });

  it('refuses a query with no session', async () => {
    const body = await ask(HABITS);
    expect(body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
  });

  it('refuses a token it did not sign', async () => {
    const body = await ask(HABITS, 'Bearer not-a-token');
    expect(body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
  });

  it('reads the caller from a Bearer token', async () => {
    const body = await ask(HABITS, `Bearer ${aliceToken}`);
    expect(body.errors).toBeUndefined();
    expect(body.data.habits).toEqual([]);
  });

  it('lets the app origin read a response', async () => {
    const response = await fetch(`${base}/healthz`, { headers: { origin: APP_ORIGIN } });
    expect(response.headers.get('access-control-allow-origin')).toBe(APP_ORIGIN);
  });

  it('gives any other origin no permission to read one', async () => {
    const response = await fetch(`${base}/healthz`, { headers: { origin: OTHER_ORIGIN } });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('refuses a query that costs too much, before running it', async () => {
    const { maxPageSize } = OPERATION_LIMIT_DEFAULTS;
    const response = await post(
      `{ habits(limit: ${maxPageSize}) { entries(limit: ${maxPageSize}) { id } } }`,
      `Bearer ${aliceToken}`,
    );
    const body: AnyBody = await response.json();
    expect(response.status).toBe(HttpStatus.BadRequest);
    expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
    expect(body.data).toBeUndefined();
  });

  it('refuses a query nested too deep', async () => {
    // One row at every level, so it is the depth and not the cost that is over.
    const levels = Array.from({ length: OPERATION_LIMIT_DEFAULTS.maxDepth }, (_, level) =>
      level % 2 === 0 ? 'entries(limit: 1)' : 'habit',
    );
    const body = await ask(`{ habits(limit: 1) { ${levels.join(' { ')} { id ${'} '.repeat(levels.length)}} }`);
    expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
    expect(body.errors[0].message).toContain('levels deep');
  });

  it('refuses a body over the limit with a 413', async () => {
    const response = await post(`{ habits { id } } # ${'x'.repeat(OVERSIZED_BODY_BYTES)}`);
    expect(response.status).toBe(HttpStatus.PayloadTooLarge);
  });

  it('serves the web client for a path it does not know', async () => {
    const response = await fetch(`${base}/habits/some-id`);
    expect(response.status).toBe(HttpStatus.Ok);
    expect(await response.text()).toBe(INDEX);
  });
});

describe('app whose database does not answer', () => {
  it('reports itself unhealthy with a 503', async () => {
    const logged = vi.spyOn(console, 'error').mockReturnValue();
    const db = await createTestDb();
    const down = Object.create(db, { execute: { value: () => Promise.reject(new Error('connection refused')) } });
    const app = await createApp({ db: down, auth: createTestAuth(db).auth });
    const sick = app.listen(0);
    await new Promise<void>((resolve) => sick.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${portOf(sick)}/healthz`);
    await new Promise<void>((resolve) => sick.close(() => resolve()));
    await closeTestDb(db);
    expect(response.status).toBe(HttpStatus.ServiceUnavailable);
    // Why is for the log. Anyone may ask, and a driver's error names hosts and users.
    expect(await response.json()).toEqual({ ok: false, version: version() });
    expect(logged.mock.calls.flat().join(' ')).toContain('connection refused');
    logged.mockRestore();
  });
});

describe('app when a resolver fails unexpectedly', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('masks the cause from the caller and logs it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = await createTestDb();
    const { auth } = createTestAuth(db);
    const token = await createSessionToken(auth, await createUser(db, 'masked@example.com'));
    const app = await createApp({ db, auth });
    const broken = app.listen(0);
    await new Promise<void>((resolve) => broken.once('listening', resolve));
    // A closed database throws a plain Error, which is not the caller's to read.
    await closeTestDb(db);
    const response = await fetch(`http://127.0.0.1:${portOf(broken)}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ query: HABITS }),
    });
    const body: AnyBody = await response.json();
    await new Promise<void>((resolve) => broken.close(() => resolve()));
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].message).toBe('Unexpected error.');
    expect(JSON.stringify(body)).not.toMatch(/PGlite|closed|stack/i);
    expect(logged).toHaveBeenCalled();
  });
});

describe('app in production', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses introspection', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const db = await createTestDb();
    const app = await createApp({ db, auth: createTestAuth(db).auth });
    const live = app.listen(0);
    await new Promise<void>((resolve) => live.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${portOf(live)}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __schema { types { name } } }' }),
    });
    const body: AnyBody = await response.json();
    await new Promise<void>((resolve) => live.close(() => resolve()));
    await closeTestDb(db);
    expect(body.data).toBeUndefined();
    expect(body.errors[0].message).toContain('introspection');
  });
});

describe('app behind a proxy', () => {
  const REQUEST = 'mutation ($email: String!) { signInMagicLink(email: $email) { status } }';
  let addresses = 0;

  /** Asks for a sign-in link for a fresh address, as the proxy would forward it for `client`. */
  async function requestLinkFrom(origin: string, client: string): Promise<AnyBody> {
    const response = await fetch(`${origin}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': client },
      body: JSON.stringify({ query: REQUEST, variables: { email: `proxied${++addresses}@example.com` } }),
    });
    return response.json();
  }

  async function served(trustProxy: number | false): Promise<{ origin: string; close: () => Promise<void> }> {
    const limiter = createRateLimiter({ maxAttempts: 1 });
    const db = await createTestDb();
    const app = await createApp({ db, auth: createTestAuth(db).auth, limiter, trustProxy });
    const proxied = app.listen(0);
    await new Promise<void>((resolve) => proxied.once('listening', resolve));
    return {
      origin: `http://127.0.0.1:${portOf(proxied)}`,
      close: async () => {
        await new Promise<void>((resolve) => proxied.close(() => resolve()));
        await closeTestDb(db);
      },
    };
  }

  it('counts each forwarded client separately when it trusts the proxy', async () => {
    const { origin, close } = await served(1);
    const first = await requestLinkFrom(origin, '203.0.113.1');
    const second = await requestLinkFrom(origin, '203.0.113.2');
    const again = await requestLinkFrom(origin, '203.0.113.1');
    await close();
    expect(first.errors).toBeUndefined();
    expect(second.errors).toBeUndefined();
    expect(again.errors[0].extensions.code).toBe(ErrorCode.TooManyRequests);
  });

  it('ignores a forwarded address it was not told to trust', async () => {
    const { origin, close } = await served(false);
    const first = await requestLinkFrom(origin, '203.0.113.1');
    // A different claimed client, the same socket: one budget, already spent.
    const second = await requestLinkFrom(origin, '203.0.113.2');
    await close();
    expect(first.errors).toBeUndefined();
    expect(second.errors[0].extensions.code).toBe(ErrorCode.TooManyRequests);
  });
});

describe('app without a web client', () => {
  it('answers 404 for a path it does not know', async () => {
    const db = await createTestDb();
    const app = await createApp({ db, auth: createTestAuth(db).auth });
    const bare = app.listen(0);
    await new Promise<void>((resolve) => bare.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${portOf(bare)}/habits/some-id`);
    await new Promise<void>((resolve) => bare.close(() => resolve()));
    await closeTestDb(db);
    expect(response.status).toBe(HttpStatus.NotFound);
  });
});
