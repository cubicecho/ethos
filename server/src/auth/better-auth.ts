import { apiKey } from '@better-auth/api-key';
import { authPreset, type MagicLink, signInPlugins } from '@cubicecho/server-kit/auth';
import type { DB } from '@ethos/db';
import { accounts, apikeys, sessions, ssoProviders, users, verifications } from '@ethos/db/schema';
import { betterAuth } from 'better-auth';
import { appUrl, authSecret, OIDC_PROVIDER_ID, type OidcConfig, serverUrl, smtpConfigured } from '../core/config.ts';
import { SIGN_IN_DEFAULTS } from '../core/defaults.ts';
import { forgetDeviceClient, keepDeviceClient } from '../sso/device-client.ts';
import { claimFirstAdmin, mayChangeSignIn, openSetupWindow } from './admin.ts';
import { sendMagicLinkEmail } from './email.ts';

// OIDC providers are @better-auth/sso rows, kept by
// @cubicecho/better-auth-oidc-pairing: the environment's (OIDC_ISSUER), and any
// paired from a setup URL. A pairing signs in at once, so the instance is built
// once, at boot, and never rebuilt.

/** What every API key Ethos mints starts with, so a leaked one is recognisable as Ethos's. */
export const API_KEY_PREFIX = 'ethos_';

/** What Ethos asks each provider to call it. */
const CLIENT_NAME = 'Ethos';

/** The header another program sends its API key in. */
export const API_KEY_HEADER = 'x-api-key';

/** Overrides for tests. Production uses the defaults. */
export interface AuthOptions {
  /** What better-auth signs with. The default is `authSecret()`. */
  secret?: string;
  /**
   * Delivers a sign-in link; tests pass a fake that captures it. The default is
   * `sendMagicLinkEmail` when SMTP is configured, and no links at all otherwise.
   */
  sendMagicLink?: (link: MagicLink) => Promise<void>;
  /**
   * The environment's OIDC provider (`oidcConfig()`), or null for none. The plugin writes it as the `oidc` row at
   * the first request, and null deletes that row. Only the instance that serves requests passes it (index.ts);
   * left out, the row is left alone, so an instance built for anything else (the one describing the GraphQL
   * fields) cannot delete the real one's. Every instance on one database must agree on it.
   */
  pinned?: OidcConfig | null;
  /**
   * When the server started, which opens the setup window (auth/admin.ts). `index.ts` passes the time it captured
   * at boot; a test passes one long ago to play an instance whose window has closed. Now, by default.
   */
  startedAt?: Date;
}

/**
 * Builds the better-auth instance. Server code calls `auth.api.*`, and none of its REST routes are mounted.
 *
 * @param db - The database sessions and pending links are kept in.
 * @param [options] - Test overrides.
 * @returns The auth instance.
 */
export function createAuth(
  db: DB,
  { secret = authSecret(), sendMagicLink, pinned, startedAt = new Date() }: AuthOptions = {},
) {
  const setupWindow = openSetupWindow(startedAt);
  const smtpDelivery = smtpConfigured() ? sendMagicLinkEmail : undefined;
  const auth = betterAuth({
    ...authPreset({
      db,
      tables: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        apikey: apikeys,
        ssoProvider: ssoProviders,
      },
      secret,
      // The OIDC callback is served here (http/sso.ts), which in development is not the app's origin.
      serverUrl: serverUrl(),
      appUrl: appUrl(),
    }),
    // Every way an account is made (a link, SECURE_LOCAL_NET, OIDC) goes through
    // better-auth's adapter, so this is the one place the first one becomes the admin.
    // No `user.create.before` names an account: an OIDC sign-in's blank name is the
    // pairing plugin's to fill in just after (`name`, else `preferred_username`, else
    // the address's local part), and a sign-in by link is named in endpoints.ts.
    databaseHooks: { user: { create: { after: async (user) => claimFirstAdmin(db, user.id) } } },
    plugins: [
      // Keys for other programs. Only the hash is stored, and the plugin's own limit
      // (ten requests a day) would starve anything that polls.
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        apiKeyHeaders: API_KEY_HEADER,
        requireName: true,
        rateLimit: { enabled: false },
      }),
      // Bearer sessions, emailed links, and the OIDC providers: the environment's, and any paired from a setup
      // URL in the app. A sign-in ends on /auth/sso with a one-time token, which the app spends over
      // GraphQL (verifyOneTimeToken), so the session never rides in a URL or a cookie.
      // An address a provider vouches for signs in to the account that has it, even
      // one Ethos never checked itself (made under SECURE_LOCAL_NET): the plugin's
      // default, since the providers are the operator's own.
      ...signInPlugins({
        appUrl: appUrl(),
        deliver: sendMagicLink ?? smtpDelivery,
        oidc: {
          clientName: CLIENT_NAME,
          canPair: ({ userId }) => mayChangeSignIn(db, userId, setupWindow),
          // Left out unless given: see `AuthOptions.pinned`.
          ...(pinned === undefined ? {} : { pinned }),
          // Heautou keeps it from the first registration, and looks under it for the
          // protected-resource metadata (http/protected-resource.ts) to offer Ethos's API.
          clientMetadata: { client_uri: serverUrl() },
          // A public client for device apps, registered with the same setup token, and gone with the provider.
          afterPair: (event) => keepDeviceClient(db, event),
          afterUnpair: (event) => forgetDeviceClient(db, event),
          settings: {
            pinnedProviderId: OIDC_PROVIDER_ID,
            handOffTokenTtlMinutes: SIGN_IN_DEFAULTS.oneTimeTokenTtlMinutes,
            providerTimeoutMs: SIGN_IN_DEFAULTS.oidcPairingTimeoutMs,
            providerName: SIGN_IN_DEFAULTS.oidcName,
            maxPairedProviders: SIGN_IN_DEFAULTS.oidcMaxProviders,
          },
        },
      }),
    ],
  });
  // The window travels with the instance whose `canPair` it decides, so what the login page is told
  // about it (sso/resolvers.ts) can never be another window than the one pairing is checked against.
  return Object.assign(auth, { setupWindow });
}

/** The better-auth instance `createAuth` builds, plugins included, and its setup window. */
export type Auth = ReturnType<typeof createAuth>;

/**
 * Reads who a request's session belongs to.
 *
 * @param auth - The auth instance.
 * @param headers - The request's headers, carrying `Authorization: Bearer`.
 * @returns The user's id, or null when there is no live session.
 */
export async function sessionUserId(auth: Auth, headers: Headers): Promise<string | null> {
  const session = await auth.api.getSession({ headers });
  return session?.user.id ?? null;
}

/**
 * Reads whose an API key is.
 *
 * @param auth - The auth instance.
 * @param key - The key as the request sent it.
 * @returns The owner's id, or null for a key that is unknown, revoked or expired.
 */
export async function apiKeyUserId(auth: Auth, key: string): Promise<string | null> {
  const result = await auth.api.verifyApiKey({ body: { key } }).catch(() => null);
  return result?.valid && result.key ? result.key.referenceId : null;
}
