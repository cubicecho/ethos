import { mountAuthRedirects, oidcSignInUrl } from '@cubicecho/server-kit/http';
import type { Express } from 'express';
import type { Auth } from '../auth/better-auth.ts';
import { appUrl, OIDC_CALLBACK_PATH, serverUrl } from '../core/config.ts';

// The two legs of an OIDC sign-in that cannot be GraphQL, because the browser
// has to be sent somewhere: out to the provider, and back from it. Both are the
// pairing plugin's routes on better-auth's handler; this file only carries them
// over HTTP.
//
// The plugin ends the callback on the app's /auth/sso with a one-time token
// instead of a session cookie, which the app spends over GraphQL
// (`verifyOneTimeToken`). Both routes are on `SERVER_URL`, better-auth's fixed
// base URL, which in development is not the app's origin.

/**
 * Where a provider sends the browser back: `${SSO_CALLBACK_PATH}/<providerId>`, the redirect URI it registered,
 * or the one the operator registered by hand for the environment's (`oidcRedirectUri`).
 */
export const SSO_CALLBACK_PATH = OIDC_CALLBACK_PATH;

/**
 * Names where a login button sends the browser for a provider.
 *
 * @param providerId - The provider's id.
 * @returns The path, on this server's origin.
 */
export function ssoSignInPath(providerId: string): string {
  return oidcSignInUrl('', providerId);
}

/**
 * Names where a login button sends the browser for a provider, absolutely: in development the app is on another
 * origin than this server.
 *
 * @param providerId - The provider's id.
 * @returns The URL, under `serverUrl()`.
 */
export function ssoSignInUrl(providerId: string): string {
  return oidcSignInUrl(serverUrl(), providerId);
}

/**
 * Mounts the start and callback routes.
 *
 * @param app - The Express app. Mount before the static handler, whose fallback would answer both.
 * @param auth - The auth instance, whose handler serves both.
 */
export function mountSso(app: Express, auth: Auth): void {
  mountAuthRedirects(app, { auth, serverUrl: serverUrl(), appUrl: appUrl() });
}
