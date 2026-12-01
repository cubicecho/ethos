import {
  ClientAuthMethod,
  DeleteOutcome,
  deleteClient,
  discover,
  PairingError,
  PairingFailure,
  pairedProviderRow,
  providerIdFor,
  type RegisteredClient,
  updateClientRedirect,
} from '@cubicecho/better-auth-oidc-pairing';
import type { DB } from '@ethos/db';
import { accounts, type OidcSettings, oidcSettings, ssoDeviceClients, ssoProviders } from '@ethos/db/schema';
import { eq } from 'drizzle-orm';
import { OIDC_PROVIDER_ID, serverUrl } from '../core/config.ts';
import { SIGN_IN_DEFAULTS } from '../core/defaults.ts';
import { SSO_CALLBACK_PATH } from '../http/sso.ts';

// Moving a pairing from `oidc_settings` (one provider, signed in through
// better-auth's genericOAuth) to `sso_providers`, where the pairing plugin keeps
// providers, and its device client to `sso_device_clients`. It runs at boot,
// before the auth instance is built, so the plugin trusts the moved provider from
// its first request.
//
// The provider registered the old callback, `/api/auth/callback/oidc`, so the
// client is moved to the new one at the provider first (RFC 7592), on SERVER_URL:
// better-auth's base URL is fixed there, and it is where the old one was too. A
// provider that refuses leaves the instance to pair again; one that cannot be
// reached keeps the old row, for the next boot to try again. The device client
// has no redirect URI, so it moves as it is.
//
// Accounts that signed in through the pairing are `accounts` rows under the old
// id, `oidc`. With no OIDC_ISSUER they can only be the pairing's, so they move to
// the new id: a device app's access token still finds its person, and nobody signs
// in twice. With OIDC_ISSUER set, `oidc` is the environment's provider's id, and
// they stay.

/** The callback the paired provider was registered on before the move. */
/** The failures that will not change by trying again: the pairing has to be made anew. */
const FINAL_FAILURES: readonly PairingFailure[] = [
  PairingFailure.Expired,
  PairingFailure.NotManaged,
  PairingFailure.Refused,
  PairingFailure.NoRegistration,
];

/** What moving the pairing did. */
export const PairingMove = {
  /** There was nothing to move. */
  None: 'NONE',
  /** The pairing is a provider row now. */
  Moved: 'MOVED',
  /** The provider would not move the client, so the pairing is gone and has to be made again. */
  Dropped: 'DROPPED',
  /** The provider could not be reached. The old row stays, and the next boot tries again. */
  Deferred: 'DEFERRED',
} as const;
/** One of the values in `PairingMove`. */
export type PairingMove = (typeof PairingMove)[keyof typeof PairingMove];

/** What `movePairing` may be told. */
export interface MoveOptions {
  /** Whether OIDC_ISSUER names a provider, whose id `oidc` then is: its accounts stay under it. */
  hasEnvProvider: boolean;
  /** How long a provider call may take. `SIGN_IN_DEFAULTS.oidcPairingTimeoutMs` by default; tests pass less. */
  providerTimeoutMs?: number;
}

/**
 * Moves the pairing in `oidc_settings`, if there is one, to `sso_providers`, with its device client.
 *
 * @param db - The database. Migrations must have run.
 * @param options - Whether the environment names a provider, and settings for the provider calls.
 * @returns What it did, with the moved provider's id or why it was not moved.
 */
export async function movePairing(
  db: DB,
  { hasEnvProvider, providerTimeoutMs = SIGN_IN_DEFAULTS.oidcPairingTimeoutMs }: MoveOptions,
): Promise<{ move: PairingMove; providerId?: string; reason?: string }> {
  const [row]: OidcSettings[] = await db.select().from(oidcSettings).limit(1);
  if (row === undefined) {
    return { move: PairingMove.None };
  }
  const settings = { providerTimeoutMs };
  const taken: Array<{ providerId: string }> = await db
    .select({ providerId: ssoProviders.providerId })
    .from(ssoProviders);
  const providerId = providerIdFor(
    row.name,
    taken.map((provider) => provider.providerId),
  );
  const client: RegisteredClient = {
    issuer: row.issuer,
    clientId: row.clientId,
    clientSecret: row.clientSecret,
    clientAuth: row.clientAuth === ClientAuthMethod.Post ? ClientAuthMethod.Post : ClientAuthMethod.Basic,
    registrationAccessToken: row.registrationAccessToken,
    registrationClientUri: row.registrationClientUri,
  };
  const device = {
    registrationAccessToken: row.deviceRegistrationAccessToken,
    registrationClientUri: row.deviceRegistrationClientUri,
  };
  try {
    const provider = await discover(row.issuer, settings);
    // What @better-auth/sso will send as `redirect_uri`, from its fixed base URL.
    const moved = await updateClientRedirect(client, `${serverUrl()}${SSO_CALLBACK_PATH}/${providerId}`, settings);
    const { clientSecret } = moved;
    if (clientSecret === null) {
      throw new PairingError(PairingFailure.Refused, 'The provider holds no client secret for this pairing.');
    }
    await db.transaction(async (tx: DB) => {
      await tx
        .insert(ssoProviders)
        .values(pairedProviderRow(providerId, row.name, { ...moved, clientSecret }, provider));
      if (row.deviceClientId !== null) {
        await tx.insert(ssoDeviceClients).values({ providerId, clientId: row.deviceClientId, ...device });
      }
      if (hasEnvProvider === false) {
        await tx.update(accounts).set({ providerId }).where(eq(accounts.providerId, OIDC_PROVIDER_ID));
      }
      await tx.delete(oidcSettings);
    });
    return { move: PairingMove.Moved, providerId };
  } catch (error) {
    const isFinal = error instanceof PairingError && FINAL_FAILURES.includes(error.reason);
    if (isFinal) {
      await db.delete(oidcSettings);
      // Nothing points at it any more. Whether the provider deleted it is its admin's to tidy.
      const outcome = await deleteClient(device, settings);
      if (outcome !== DeleteOutcome.Removed && outcome !== DeleteOutcome.NotManaged) {
        console.warn(`[sso] the provider did not delete the old pairing's device client: ${outcome}`);
      }
      return { move: PairingMove.Dropped, reason: error.message };
    }
    if (error instanceof PairingError) {
      return { move: PairingMove.Deferred, reason: error.message };
    }
    throw error;
  }
}
