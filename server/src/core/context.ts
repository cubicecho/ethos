import type { RateLimiter } from '@cubicecho/server-kit/auth';
import type { DB } from '@ethos/db';
import type { Auth } from '../auth/better-auth.ts';
import type { ProviderTokens } from '../auth/provider-tokens.ts';
import type { Loaders } from '../graphql/loaders.ts';

/** What `Context.ip` holds when the socket reports no address. One shared budget, not none. */
export const UNKNOWN_IP = 'unknown';

/**
 * What a request proved who it is with: a person's session, a key another program holds, or an
 * access token an OIDC provider issued a device app for Ethos's API (auth/provider-tokens.ts).
 * Each acts as its user on every row, but signing in and out, sessions and keys are a session's alone.
 */
export const Credential = {
  Session: 'session',
  ApiKey: 'apiKey',
  ProviderToken: 'providerToken',
} as const;
export type Credential = (typeof Credential)[keyof typeof Credential];

/**
 * What every resolver — generated or hand-written — is handed. `userId` is the
 * only thing that says who the caller is: it comes from the request's session, API
 * key or provider access token, and nothing downstream may take it from an argument.
 */
export interface Context {
  db: DB;
  /** The better-auth instance, built once at boot; the auth resolvers call `auth.api.*`. */
  auth: Auth;
  /** What checks a provider access token sent as a bearer. */
  providerTokens: ProviderTokens;
  userId: string | null;
  /** What `userId` was read from, or null when nobody is signed in. */
  credential: Credential | null;
  /** The request's headers. Signing out reads the session from them. */
  headers: Headers;
  /** The client's address as Express resolved it under `TRUST_PROXY`. `UNKNOWN_IP` when there is none. */
  ip: string;
  /** Sign-in throttle; the auth mutations call it. */
  limiter: RateLimiter;
  loaders: Loaders;
}
