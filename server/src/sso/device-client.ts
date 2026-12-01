import { DeleteOutcome, deleteClient, type PairedEvent, type UnpairedEvent } from '@cubicecho/better-auth-oidc-pairing';
import type { DB } from '@ethos/db';
import * as dbSchema from '@ethos/db/schema';
import { eq } from 'drizzle-orm';
import { oidcDeviceClientId, serverUrl } from '../core/config.ts';
import { MS_PER_SECOND } from '../core/consts.ts';
import { SIGN_IN_DEFAULTS } from '../core/defaults.ts';

// The public client device apps (Home Assistant) use at a provider for the
// device flow (RFC 8628). When a provider's discovery document offers the device
// flow, pairing registers one beside Ethos's own client, with the same setup
// token (`keepDeviceClient`, the pairing plugin's `afterPair`), and keeps it in
// `sso_device_clients` under the provider's id. A provider that allows the token
// once refuses it, and pairing goes on without one. Unpairing deletes it at the
// provider (RFC 7592, `forgetDeviceClient`, the plugin's `afterUnpair`).
//
// The provider may hold the client's device flow back until its admin turns it
// on: heautou does, and removes the client when they turn it off. Ethos reads its
// registration to see which (`deviceClientId`), and remembers the answer for
// SIGN_IN_DEFAULTS.deviceClientCheckSeconds, because `authConfig` is read signed out.
//
// The setup token is a credential: it is sent once, to the registration endpoint
// the issuer's own discovery document names, and never logged or stored.

/** The device code grant (RFC 8628). */
export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** What Ethos asks the provider to call its client for device apps. */
const DEVICE_CLIENT_NAME = 'Ethos devices';

/** The grant that keeps a device app signed in after the device flow. */
const REFRESH_TOKEN_GRANT = 'refresh_token';

/** What deleting the client at the provider may say without it being worth a warning. */
const QUIET_OUTCOMES: readonly string[] = [DeleteOutcome.Removed, DeleteOutcome.AlreadyGone, DeleteOutcome.NotManaged];

/** Where a provider came from, as `deviceClientId` needs to know: the pairing plugin's `source`. */
export const DeviceClientSource = {
  Env: 'env',
  Paired: 'paired',
} as const;
/** One of the values in `DeviceClientSource`. */
export type DeviceClientSource = (typeof DeviceClientSource)[keyof typeof DeviceClientSource];

/** The last answer a provider gave about one device client, and until when it stands. */
interface Checked {
  hasDeviceFlow: boolean;
  /** When to ask again, in epoch milliseconds. */
  until: number;
}

/** The answers, by the device client's registration URI. */
const checked = new Map<string, Checked>();

/**
 * Reads a JSON response's body.
 *
 * @param response - The provider's answer.
 * @returns The body, or an empty object when it has none.
 */
async function json(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Reads a value that should be text.
 *
 * @param value - The value.
 * @returns It, or null when it is missing, empty or not a string.
 */
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Whether a discovery document offers the device flow, so a device client is worth asking for.
 *
 * @param document - The provider's discovery document.
 * @returns True with a device authorization endpoint and the device code grant among the grants. A provider that
 *   lists no grants is taken at its device endpoint's word.
 */
export function offersDeviceFlow(document: Readonly<Record<string, unknown>>): boolean {
  const grants = Array.isArray(document.grant_types_supported) ? document.grant_types_supported : null;
  const hasEndpoint = text(document.device_authorization_endpoint) !== null;
  return hasEndpoint && (grants === null || grants.includes(DEVICE_CODE_GRANT));
}

/** What Ethos asks its device client to be registered as: public, no redirect, the device flow. */
function deviceClientMetadata() {
  return {
    client_name: DEVICE_CLIENT_NAME,
    client_uri: serverUrl(),
    redirect_uris: [],
    token_endpoint_auth_method: 'none',
    grant_types: [DEVICE_CODE_GRANT, REFRESH_TOKEN_GRANT],
    response_types: [],
  };
}

/** The device client a provider registered. */
interface DeviceRegistration {
  clientId: string;
  registrationAccessToken: string | null;
  registrationClientUri: string | null;
}

/**
 * Registers the device client with the setup URL's token, after Ethos's own client.
 *
 * @param endpoint - The registration endpoint.
 * @param token - The initial access token.
 * @returns The client, or null when the provider registered none. Never throws.
 */
async function registerDeviceClient(endpoint: string, token: string): Promise<DeviceRegistration | null> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(deviceClientMetadata()),
      signal: AbortSignal.timeout(SIGN_IN_DEFAULTS.oidcPairingTimeoutMs),
    });
    if (response.ok === false) {
      console.warn(`[sso] the OIDC provider answered ${response.status} to registering a device client`);
      return null;
    }
    const body = await json(response);
    const clientId = text(body.client_id);
    if (clientId === null) {
      return null;
    }
    return {
      clientId,
      registrationAccessToken: text(body.registration_access_token),
      registrationClientUri: text(body.registration_client_uri),
    };
  } catch {
    console.warn('[sso] could not register a device client with the OIDC provider');
    return null;
  }
}

/**
 * Registers and keeps a device client for a provider just paired, when its discovery offers the device flow. The
 * pairing plugin's `afterPair`. A provider that will not register one leaves the pairing done without it, as it
 * always has: device sign-in is then for the provider's admin to set up by hand.
 *
 * @param db - The database.
 * @param event - The pairing, with the setup token and the discovery document.
 * @throws When the client was registered but could not be stored. It is deleted at the provider first, and the
 *   plugin then undoes the pairing.
 */
export async function keepDeviceClient(db: DB, event: PairedEvent): Promise<void> {
  if (offersDeviceFlow(event.provider.document) === false) {
    return;
  }
  const device = await registerDeviceClient(event.provider.registrationEndpoint, event.setup.token);
  if (device === null) {
    return;
  }
  const row = { providerId: event.providerId, ...device };
  try {
    await db
      .insert(dbSchema.ssoDeviceClients)
      .values(row)
      .onConflictDoUpdate({ target: dbSchema.ssoDeviceClients.providerId, set: row });
  } catch (error) {
    await deleteClient(device, { providerTimeoutMs: SIGN_IN_DEFAULTS.oidcPairingTimeoutMs });
    throw error;
  }
  forgetDeviceClientCheck();
}

/**
 * Deletes a provider's device client at the provider and forgets it. The pairing plugin's `afterUnpair`.
 *
 * @param db - The database.
 * @param event - The provider just unpaired.
 *
 * @remarks
 * Forgotten whatever the provider answers; whether it is gone there is the provider's admin's to tidy.
 */
export async function forgetDeviceClient(db: DB, event: Pick<UnpairedEvent, 'providerId'>): Promise<void> {
  const byProvider = eq(dbSchema.ssoDeviceClients.providerId, event.providerId);
  const [row]: dbSchema.SsoDeviceClient[] = await db.select().from(dbSchema.ssoDeviceClients).where(byProvider);
  if (row === undefined) {
    return;
  }
  const outcome = await deleteClient(row, { providerTimeoutMs: SIGN_IN_DEFAULTS.oidcPairingTimeoutMs });
  if (QUIET_OUTCOMES.includes(outcome) === false) {
    console.warn(`[sso] the provider did not delete the device client for ${event.providerId}: ${outcome}`);
  }
  await db.delete(dbSchema.ssoDeviceClients).where(byProvider);
  forgetDeviceClientCheck();
}

/**
 * Asks the provider whether the device client has the device flow now.
 *
 * @param uri - Its registration client URI.
 * @param token - Its registration access token.
 * @returns True when its registration lists the device code grant. False when it does not, the client is gone, or
 *   the provider cannot be reached.
 */
async function hasDeviceFlow(uri: string, token: string): Promise<boolean> {
  try {
    const response = await fetch(uri, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(SIGN_IN_DEFAULTS.oidcPairingTimeoutMs),
    });
    if (response.ok === false) {
      return false;
    }
    const grants = (await json(response)).grant_types;
    return Array.isArray(grants) && grants.includes(DEVICE_CODE_GRANT);
  } catch {
    return false;
  }
}

/**
 * Names the device client to tell device apps about, for one provider.
 *
 * @param db - The database.
 * @param provider - The provider: its id, and where it came from.
 * @param [hasEnvProvider] - Whether `OIDC_ISSUER` names a provider. Without one, `OIDC_DEVICE_CLIENT_ID` still wins
 *   over a paired provider's own client, as it did when there could only be one provider.
 * @param [now] - The clock, in epoch milliseconds.
 * @returns For the environment's provider, `OIDC_DEVICE_CLIENT_ID`. For a paired one, `OIDC_DEVICE_CLIENT_ID` when
 *   there is no environment provider, else the device client pairing registered while it has the device flow. Else
 *   null.
 */
export async function deviceClientId(
  db: DB,
  provider: { providerId: string; source: DeviceClientSource },
  hasEnvProvider = false,
  now = Date.now(),
): Promise<string | null> {
  const fromEnv = oidcDeviceClientId();
  if (provider.source === DeviceClientSource.Env) {
    return fromEnv;
  }
  if (fromEnv !== null && hasEnvProvider === false) {
    return fromEnv;
  }
  const [row]: dbSchema.SsoDeviceClient[] = await db
    .select()
    .from(dbSchema.ssoDeviceClients)
    .where(eq(dbSchema.ssoDeviceClients.providerId, provider.providerId));
  const uri = row?.registrationClientUri;
  const token = row?.registrationAccessToken;
  if (!row || !uri || !token) {
    return null;
  }
  let answer = checked.get(uri);
  if (answer === undefined || answer.until <= now) {
    answer = {
      hasDeviceFlow: await hasDeviceFlow(uri, token),
      until: now + SIGN_IN_DEFAULTS.deviceClientCheckSeconds * MS_PER_SECOND,
    };
    checked.set(uri, answer);
  }
  return answer.hasDeviceFlow ? row.clientId : null;
}

/** Forgets the remembered answers, so the next read asks the provider. For pairing changes, and tests. */
export function forgetDeviceClientCheck(): void {
  checked.clear();
}
