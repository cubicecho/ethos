import type { Server } from 'node:http';
import { BOTH_ERAS, type connectLatest } from '@cubicecho/mcp-host/testing';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import { checkMcpBudget } from '@cubicecho/server-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_KEY_HEADER } from '../../auth/better-auth.ts';
import { MCP_NAME } from '../../graphql/mcp.ts';
import { createApp } from '../../http/app.ts';
import {
  closeTestDb,
  createApiKeyFor,
  createClient,
  createSessionToken,
  createTestAuth,
  createTestDb,
  createUser,
  portOf,
  type TestDb,
} from '../helpers.ts';

// /mcp over a real socket, as an MCP client of each era would call it. What is asserted is
// that an agent meets the same caller and the same row scope a browser does.

/** Connects a client of one era. */
type Connect = typeof connectLatest;

/** A connected test client. */
type Client = Awaited<ReturnType<Connect>>;

let db: TestDb;
let on: Server;
let off: Server;
let aliceToken: string;
let aliceKey: string;

/**
 * Waits for a server to listen.
 *
 * @param server - The server.
 * @returns Where it serves /mcp.
 */
async function listening(server: Server): Promise<string> {
  if (server.listening === false) {
    await new Promise<void>((resolve) => server.once('listening', resolve));
  }
  return `http://127.0.0.1:${portOf(server)}/mcp`;
}

let onUrl: string;
let offUrl: string;

beforeAll(async () => {
  db = await createTestDb();
  const aliceId = await createUser(db, 'alice@example.com');
  const bobId = await createUser(db, 'bob@example.com');
  const create = 'mutation ($values: CreateHabitInput!) { createHabit(values: $values) { id } }';
  await createClient(db, aliceId).expectOk(create, { values: { name: 'Read' } });
  await createClient(db, bobId).expectOk(create, { values: { name: 'Run' } });
  const { auth } = createTestAuth(db);
  aliceToken = await createSessionToken(auth, aliceId);
  aliceKey = (await createApiKeyFor(auth, aliceId)).key;
  on = (await createApp({ db, auth, mcp: true })).listen(0);
  off = (await createApp({ db, auth })).listen(0);
  onUrl = await listening(on);
  offUrl = await listening(off);
});

afterAll(async () => {
  await Promise.all([on, off].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await closeTestDb(db);
});

/** The door over the real socket, so the caller is read off the Node request as in production. */
const overSocket = { fetch: (request: Request) => fetch(request) };

/**
 * Runs `use` with a client of one era, and closes it after.
 *
 * @param connect - The era's connect.
 * @param use - What to do with the client.
 * @param [credential] - Headers that sign the client in.
 * @returns What `use` returns.
 */
async function withClient<T>(
  connect: Connect,
  use: (client: Client) => Promise<T>,
  credential: Record<string, string> = {},
): Promise<T> {
  const client = await connect(overSocket, { url: onUrl, headers: credential });
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

/**
 * Calls the `habits` tool, and reads whatever came back, a refusal included.
 *
 * @param connect - The era's connect.
 * @param [credential] - Headers that sign the client in.
 * @returns The result as JSON, or the error's message when the call failed.
 */
async function callHabits(connect: Connect, credential?: Record<string, string>): Promise<string> {
  try {
    return JSON.stringify(
      await withClient(connect, (client) => client.callTool({ name: 'habits', arguments: {} }), credential),
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('/mcp', () => {
  it('is a 404 of its own, not the web client, when switched off', async () => {
    const response = await fetch(offUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(response.status).toBe(HttpStatus.NotFound);
    expect(response.headers.get('content-type')).toContain('application/json');
  });
});

describe.each(BOTH_ERAS)('/mcp, %s era', (_era, connect) => {
  const toolNames = (): Promise<string[]> =>
    withClient(connect, async (client) => (await client.listTools()).tools.map((tool) => tool.name));

  checkMcpBudget(() => withClient(connect, async (client) => (await client.listTools()).tools));

  it('says who it is', async () => {
    const name = await withClient(connect, async (client) => client.getServerVersion()?.name);
    expect(name).toBe(MCP_NAME);
  });

  it('offers the queries and no mutation', async () => {
    const names = await toolNames();
    expect(names).toContain('habits');
    expect(names.filter((name) => /^(create|update|delete|mark|clear|request|verify|sign)/.test(name))).toEqual([]);
  });

  it('offers no query that answers with session tokens', async () => {
    const names = await toolNames();
    expect(names.filter((name) => /session/i.test(name))).toEqual([]);
  });

  it("returns the caller's habits and nobody else's", async () => {
    const result = await withClient(connect, (client) => client.callTool({ name: 'habits', arguments: {} }), {
      authorization: `Bearer ${aliceToken}`,
    });
    const text = JSON.stringify(result);
    expect(result.isError ?? false).toBe(false);
    expect(text).toContain('effectiveTarget');
    expect(text).toContain('Read');
    expect(text).not.toContain('Run');
  });

  it("takes an API key, and returns its owner's habits and nobody else's", async () => {
    const result = await withClient(connect, (client) => client.callTool({ name: 'habits', arguments: {} }), {
      [API_KEY_HEADER]: aliceKey,
    });
    const text = JSON.stringify(result);
    expect(result.isError ?? false).toBe(false);
    expect(text).toContain('Read');
    expect(text).not.toContain('Run');
  });

  it('refuses a key that is not one', async () => {
    expect(await callHabits(connect, { [API_KEY_HEADER]: 'ethos_nope' })).toContain(ErrorCode.Unauthenticated);
  });

  it('offers no tool for managing keys', async () => {
    expect((await toolNames()).filter((name) => /apikey/i.test(name))).toEqual([]);
  });

  it('refuses a call with no session', async () => {
    const text = await callHabits(connect);
    expect(text).toContain(ErrorCode.Unauthenticated);
    expect(text).not.toContain('Read');
  });
});
