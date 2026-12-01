import { createRateLimiter, type RateLimiter } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SECONDS_PER_MINUTE } from '../../core/consts.ts';
import { closeTestDb, createClient, createTestDb, resetTestDb, TEST_IP, type TestDb } from '../helpers.ts';

const REQUEST = `mutation ($email: String!) { signInMagicLink(email: $email) { status } }`;
const PAIR = `mutation ($url: String!) { pairSso(setupUrl: $url) { __typename } }`;
const VERIFY = `mutation ($token: String!) { magicLinkVerify(token: $token) { token } }`;

const SETTINGS = { maxAttempts: 2, windowMinutes: 1 };
const WINDOW_SECONDS = SETTINGS.windowMinutes * SECONDS_PER_MINUTE;
const OTHER_IP = '203.0.113.7';

let clock: number;
let limiter: RateLimiter;

beforeEach(() => {
  clock = 0;
  limiter = createRateLimiter(SETTINGS, () => clock);
});

describe('sign-in throttling', () => {
  let db: TestDb;
  let addresses = 0;
  const nextEmail = () => `throttled${++addresses}@example.com`;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(() => closeTestDb(db));

  beforeEach(async () => {
    await resetTestDb(db);
  });

  it('limits one address, whichever machine asks', async () => {
    const email = nextEmail();
    await createClient(db, null, { limiter, ip: TEST_IP }).expectOk(REQUEST, { email });
    await createClient(db, null, { limiter, ip: OTHER_IP }).expectOk(REQUEST, { email });
    const error = await createClient(db, null, { limiter, ip: '198.51.100.9' }).expectError(REQUEST, { email });
    expect(error.extensions).toMatchObject({ code: ErrorCode.TooManyRequests, retryAfter: WINDOW_SECONDS });
  });

  it('limits one machine, whichever address it asks for', async () => {
    const client = createClient(db, null, { limiter });
    await client.expectOk(REQUEST, { email: nextEmail() });
    await client.expectOk(REQUEST, { email: nextEmail() });
    const error = await client.expectError(REQUEST, { email: nextEmail() });
    expect(error.code).toBe(ErrorCode.TooManyRequests);
  });

  it('treats one address in two spellings as one', async () => {
    const email = nextEmail();
    await createClient(db, null, { limiter, ip: TEST_IP }).expectOk(REQUEST, { email });
    await createClient(db, null, { limiter, ip: OTHER_IP }).expectOk(REQUEST, { email: email.toUpperCase() });
    const error = await createClient(db, null, { limiter, ip: '198.51.100.9' }).expectError(REQUEST, {
      email: ` ${email} `,
    });
    expect(error.code).toBe(ErrorCode.TooManyRequests);
  });

  it('limits verifying a link, valid or not', async () => {
    const client = createClient(db, null, { limiter });
    expect((await client.expectError(VERIFY, { token: 'not-a-token' })).code).toBe(ErrorCode.BadUserInput);
    expect((await client.expectError(VERIFY, { token: 'nor-this' })).code).toBe(ErrorCode.BadUserInput);
    const error = await client.expectError(VERIFY, { token: 'a-third' });
    expect(error.code).toBe(ErrorCode.TooManyRequests);
  });

  it('gives requesting and verifying a budget each', async () => {
    const client = createClient(db, null, { limiter });
    await client.expectOk(REQUEST, { email: nextEmail() });
    await client.expectOk(REQUEST, { email: nextEmail() });
    const error = await client.expectError(VERIFY, { token: 'not-a-token' });
    expect(error.code).toBe(ErrorCode.BadUserInput);
  });

  it('limits pairing a provider, before its setup URL is looked at', async () => {
    const client = createClient(db, null, { limiter });
    await client.expectError(PAIR, { url: 'not a url' });
    await client.expectError(PAIR, { url: 'not a url' });
    const error = await client.expectError(PAIR, { url: 'not a url' });
    expect(error.code).toBe(ErrorCode.TooManyRequests);
  });
});
