import type { DB } from '@ethos/db';
import * as dbSchema from '@ethos/db/schema';
import { inArray } from 'drizzle-orm';

// The providers the pairing plugin keeps, read straight from its table for what
// the server decides on its own: whose access tokens are a bearer
// (auth/provider-tokens.ts) and which authorization servers the protected-resource
// metadata names. Read per request, so a pairing counts from the next one. The
// plugin's own `listOidcProviders` hides issuers from callers who may not pair,
// which is right for GraphQL and wrong for these.

/** The `source` values the pairing plugin writes. A row with another is not its. */
const PLUGIN_SOURCES = ['env', 'paired'];

/** A provider whose tokens Ethos may be handed. */
export interface TrustedProvider {
  providerId: string;
  /** As the plugin stored it: the pasted issuer, or `OIDC_ISSUER`, with no trailing slash. */
  issuer: string;
}

/**
 * Lists the providers in effect.
 *
 * @param db - The database.
 * @returns Every provider the pairing plugin keeps, the environment's included, in no set order.
 */
export async function trustedProviders(db: DB): Promise<TrustedProvider[]> {
  return db
    .select({ providerId: dbSchema.ssoProviders.providerId, issuer: dbSchema.ssoProviders.issuer })
    .from(dbSchema.ssoProviders)
    .where(inArray(dbSchema.ssoProviders.source, PLUGIN_SOURCES));
}
