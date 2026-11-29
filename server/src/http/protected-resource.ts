import type { DB } from '@ethos/db';
import type { Express } from 'express';
import { oidcApiAudience, serverUrl } from '../core/config.ts';
import type { Context } from '../core/context.ts';
import { trustedProviders } from '../sso/providers.ts';

// OAuth 2.0 Protected Resource Metadata (RFC 9728): how a client that holds no
// credential yet (a device app such as Home Assistant) learns which
// authorization server issues tokens for this API, and which audience to ask
// for. Heautou reads it too, under the `client_uri` pairing registered, to offer
// its admin Ethos's API. The authorization servers are the providers in effect,
// read per request, so pairing one shows here without a restart.

/** The well-known path RFC 9728 names. */
export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';

/** What this API calls itself in its metadata. */
const RESOURCE_NAME = 'Ethos';

/** What the metadata document says. */
export interface ProtectedResourceMetadata {
  /** The API audience a token must be issued for. */
  resource: string;
  /** Every provider's issuer, sorted, or none while there is no provider. */
  authorization_servers: string[];
  bearer_methods_supported: ['header'];
  resource_name: string;
}

/**
 * Builds the metadata as it stands now.
 *
 * @param db - The database, where the providers in effect are.
 * @returns The document.
 */
export async function protectedResourceMetadata(db: DB): Promise<ProtectedResourceMetadata> {
  const providers = await trustedProviders(db);
  return {
    resource: oidcApiAudience(),
    authorization_servers: [...new Set(providers.map((provider) => provider.issuer))].sort(),
    bearer_methods_supported: ['header'],
    resource_name: RESOURCE_NAME,
  };
}

/**
 * Serves the metadata at the well-known path, and at that path followed by the resource's own path
 * (`/.well-known/oauth-protected-resource/graphql`), which is where RFC 9728 §3.1 has a client look for a resource
 * that has a path.
 *
 * @param app - The Express app. Mount before the web client's fallback, which would answer both.
 * @param db - The database, where the providers in effect are.
 */
export function mountProtectedResource(app: Express, db: DB): void {
  const paths = [PROTECTED_RESOURCE_PATH];
  const audience = oidcApiAudience();
  const resourcePath = URL.canParse(audience) ? new URL(audience).pathname.replace(/\/+$/, '') : '';
  if (resourcePath !== '') {
    paths.push(`${PROTECTED_RESOURCE_PATH}${resourcePath}`);
  }
  app.get(paths, (_request, response, next) => {
    protectedResourceMetadata(db).then((metadata) => response.json(metadata), next);
  });
}

/**
 * Builds the `WWW-Authenticate` challenge for a request whose bearer was refused, while there is a provider to get a
 * good one from (RFC 6750 §3, RFC 9728 §5.1). GraphQL answers a refused credential with HTTP 200 and UNAUTHENTICATED
 * on the field, never 401, so the challenge rides on that 200.
 *
 * @param context - The request's context: its database, headers and caller.
 * @returns The header's value, or null when there is nothing to say.
 */
export async function bearerChallenge({
  db,
  headers,
  userId,
}: Pick<Context, 'db' | 'headers' | 'userId'>): Promise<string | null> {
  const hasBearer = headers.get('authorization')?.startsWith('Bearer ') ?? false;
  if (userId !== null || hasBearer === false) {
    return null;
  }
  // Asked last: only a refused bearer costs the read.
  if ((await trustedProviders(db)).length === 0) {
    return null;
  }
  return `Bearer error="invalid_token", resource_metadata="${serverUrl()}${PROTECTED_RESOURCE_PATH}"`;
}
