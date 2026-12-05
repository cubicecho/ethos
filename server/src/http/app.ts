import { createRateLimiter, type RateLimiter } from '@cubicecho/server-kit/auth';
import { checkHealth, createStaticHandler, HTTP_DEFAULTS, HttpStatus } from '@cubicecho/server-kit/http';
import type { DB } from '@ethos/db';
import cors from 'cors';
import express, { type Express } from 'express';
import type { Auth } from '../auth/better-auth.ts';
import { createProviderTokens } from '../auth/provider-tokens.ts';
import { oidcApiAudience, version } from '../core/config.ts';
import { SERVER_DEFAULTS, type ServerSettings } from '../core/defaults.ts';
import { createSchema } from '../graphql/build-schema.ts';
import { createContextFactory, createGraphQLHandler } from '../graphql/handler.ts';
import { createMcpHandler } from '../graphql/mcp.ts';
import { mountProtectedResource } from './protected-resource.ts';
import { mountSso } from './sso.ts';

/** What the app talks to. Tests pass PGlite. */
export interface AppDeps {
  db: DB;
  /**
   * The auth instance, built once (index.ts). Tests pass one that captures links. A pairing is a row the
   * pairing plugin reads per sign-in, so nothing is ever rebuilt.
   */
  auth: Auth;
  /** Sign-in throttle. Tests pass a tighter one; the default is `createRateLimiter()`. */
  limiter?: RateLimiter;
  /** Origins a browser may call from, or `true` for any. The default is none but the app's own. */
  allowedOrigins?: string[] | true;
  /** Express's `trust proxy`: whether, and how far, to believe `X-Forwarded-For`. */
  trustProxy?: ServerSettings['trustProxy'];
  /** Whether /mcp serves the queries as MCP tools. Off, it answers 404. */
  mcp?: boolean;
  /** The built web client's directory. Left out in tests that do not serve it. */
  staticDir?: string;
}

/** The Express app, and what its routes hold open until shutdown. */
export type App = Express & {
  /** Ends the MCP door's in-flight exchanges. Call it once the server has drained, before closing the database. */
  close(): Promise<void>;
};

/**
 * Builds the Express app: /graphql, /mcp, /healthz, the OIDC redirects, the protected-resource
 * metadata and the web client.
 *
 * It does not listen, migrate or read the environment, so a test can build the
 * app production runs.
 *
 * @param deps - The database, and what the environment would otherwise decide.
 * @returns The app, with a `close` for shutdown.
 */
export async function createApp({
  db,
  auth,
  limiter = createRateLimiter(),
  allowedOrigins = [],
  trustProxy = SERVER_DEFAULTS.trustProxy,
  mcp = SERVER_DEFAULTS.mcp,
  staticDir,
}: AppDeps): Promise<App> {
  const app = express();

  // Decides what `request.ip` is, and the sign-in throttle is keyed by it.
  app.set('trust proxy', trustProxy);
  app.use(cors({ origin: allowedOrigins }));
  const { schema } = createSchema(db);
  // One for the app's life: it keeps each provider's keys between requests.
  const providerTokens = createProviderTokens(oidcApiAudience());
  const contextFor = createContextFactory({ db, auth, providerTokens, limiter });
  const graphql = createGraphQLHandler(schema, contextFor);
  app.use(graphql.graphqlEndpoint, express.json({ limit: HTTP_DEFAULTS.bodyLimit }));
  // `all`, not `use`: a mounted `use` strips the path, and Yoga matches graphqlEndpoint itself.
  app.all(graphql.graphqlEndpoint, (request, response) => graphql(request, response));
  let close = async (): Promise<void> => {};
  if (mcp) {
    const serveMcp = createMcpHandler(schema, contextFor);
    app.all('/mcp', express.json({ limit: HTTP_DEFAULTS.bodyLimit }), (request, response) =>
      serveMcp(request, response),
    );
    close = () => serveMcp.close();
  } else {
    // Answered here, or the web client's fallback would hand an MCP client a page.
    app.all('/mcp', (_request, response) => {
      response.status(HttpStatus.NotFound).json({ error: 'MCP is switched off on this server. Set MCP_ENABLED=true.' });
    });
  }
  app.get('/healthz', async (_request, response) => {
    const health = await checkHealth(db, version());
    response.status(health.ok ? HttpStatus.Ok : HttpStatus.ServiceUnavailable).json(health);
  });
  // Before the static handler, whose fallback would answer both paths with the app. Always
  // mounted, because a provider can be paired while the server runs.
  mountSso(app, auth);
  // Where a device app learns which providers issue tokens for this API (RFC 9728).
  mountProtectedResource(app, db);
  if (staticDir !== undefined) {
    const serveStatic = createStaticHandler(staticDir);
    app.use((request, response) => serveStatic(request, response));
  }
  return Object.assign(app, { close });
}
