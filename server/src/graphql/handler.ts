import type { RateLimiter } from '@cubicecho/server-kit/auth';
import { graphqlLogger, REQUEST_ID, useOperationLimits } from '@cubicecho/server-kit/graphql';
import type { DB } from '@ethos/db';
import type { Request, Response } from 'express';
import { type GraphQLSchema, NoSchemaIntrospectionCustomRule } from 'graphql';
import { createYoga, type Plugin } from 'graphql-yoga';
import type { Auth } from '../auth/better-auth.ts';
import { readCaller } from '../auth/caller.ts';
import type { ProviderTokens } from '../auth/provider-tokens.ts';
import { isProduction } from '../core/config.ts';
import { type Context, UNKNOWN_IP } from '../core/context.ts';
import { OPERATION_LIMIT_OVERRIDES } from '../core/defaults.ts';
import { bearerChallenge } from '../http/protected-resource.ts';
import { createLoaders } from './loaders.ts';

/** What every request's context is built from. */
export interface ContextDeps {
  db: DB;
  /** The auth instance, built once: a pairing is a row it reads per sign-in. */
  auth: Auth;
  /** What checks provider access tokens, kept across requests for the keys it fetched. */
  providerTokens: ProviderTokens;
  limiter: RateLimiter;
}

/** Builds one request's context from its headers and the caller's address. */
export type ContextFactory = (headers: Headers, ip?: string) => Promise<Context>;

/**
 * Builds the context factory /graphql and /mcp share, so both read the caller the same way.
 *
 * Loaders are built per call: their batching is only ever valid within one
 * request, and their cache must not outlive it.
 *
 * @param deps - The database, the auth instance, the token verifier and the sign-in limiter every resolver is given.
 * @returns The factory.
 */
export function createContextFactory({ db, auth, providerTokens, limiter }: ContextDeps): ContextFactory {
  return async (headers, ip = UNKNOWN_IP) => {
    const { userId, credential } = await readCaller({ auth, db, providerTokens }, headers);
    return {
      db,
      auth,
      providerTokens,
      limiter,
      userId,
      credential,
      headers,
      ip,
      loaders: createLoaders(db),
    };
  };
}

/** What Express hands Yoga alongside the fetch request. */
interface ServerContext {
  req?: Request;
  /** For a header Yoga's own response does not cover. Absent when a test calls `yoga.fetch`. */
  res?: Response;
}

/**
 * Refuses introspection, so a production instance does not hand out its schema.
 *
 * @returns The plugin, for `createYoga({ plugins })`.
 */
function useNoIntrospection(): Plugin {
  return {
    onValidate: ({ addValidationRule }) => {
      addValidationRule(NoSchemaIntrospectionCustomRule);
    },
  };
}

/**
 * Builds the Yoga handler for /graphql.
 *
 * A refused bearer, while there is an OIDC provider, gets a `WWW-Authenticate` challenge naming the
 * protected-resource metadata (http/protected-resource.ts), so a device app knows where to get a token.
 *
 * @param schema - The schema to serve.
 * @param contextFor - Builds a request's context.
 * @returns The Yoga instance, callable as Express middleware.
 */
export function createGraphQLHandler(schema: GraphQLSchema, contextFor: ContextFactory) {
  return createYoga<ServerContext, Context>({
    schema,
    graphqlEndpoint: '/graphql',
    graphiql: isProduction() === false,
    // Masked errors are logged here with their real cause.
    logging: graphqlLogger,
    requestId: REQUEST_ID,
    plugins: [useOperationLimits(OPERATION_LIMIT_OVERRIDES), ...(isProduction() ? [useNoIntrospection()] : [])],
    context: async ({ request, req, res }) => {
      // Express's view of the caller, which honours TRUST_PROXY.
      const context = await contextFor(request.headers, req?.ip);
      const challenge = await bearerChallenge(context);
      // Node merges this with the headers Yoga writes.
      if (challenge !== null && res !== undefined && res.headersSent === false) {
        res.setHeader('WWW-Authenticate', challenge);
      }
      return context;
    },
  });
}
