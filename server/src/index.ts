import './core/preflight.ts';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopOnSignals } from '@cubicecho/server-kit/http';
import { closeDatabase, db } from '@ethos/db';
import { CannotCreateDatabaseError, prepareDatabase } from '@ethos/db/create';
import { errorCode, RETRYABLE_CODES } from '@ethos/db/wait';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { hasUsers } from './auth/admin.ts';
import { createAuth } from './auth/better-auth.ts';
import {
  allowedOrigins,
  databaseUrl,
  dbConnectTimeoutMs,
  mcpEnabled,
  oidcApiAudience,
  oidcConfig,
  oidcRedirectUri,
  port,
  secureLocalNet,
  smtpConfigured,
  trustProxy,
} from './core/config.ts';
import { createApp } from './http/app.ts';
import { movePairing, PairingMove } from './sso/migrate.ts';

export type { Context } from './core/context.ts';

/** Where Postgres listens when a connection string names no port. */
const DEFAULT_POSTGRES_PORT = 5432;
/** Every interface. The container's port mapping decides who can reach it. */
const LISTEN_HOST = '0.0.0.0';

// Captured first, before the database is waited for: the setup window (auth/admin.ts) runs from here.
const startedAt = new Date();
const __dirname = dirname(fileURLToPath(import.meta.url));

// Wait out a Postgres that is still starting rather than exit on the first refused
// connection, and create the database when the server is up without it.
try {
  await prepareDatabase(db, databaseUrl(), { connectTimeoutMs: dbConnectTimeoutMs() });
} catch (error) {
  if (error instanceof CannotCreateDatabaseError) {
    console.error(`[boot] ${error.message}`);
    process.exit(1);
  }
  // A misconfigured DATABASE_URL would otherwise surface as a driver stack
  // trace. Name the actual problem instead.
  const code = errorCode(error);
  if (code !== undefined && RETRYABLE_CODES.includes(code)) {
    const target = new URL(databaseUrl());
    console.error(
      `[boot] Cannot reach Postgres at ${target.hostname}:${target.port || DEFAULT_POSTGRES_PORT} (${code}).`,
    );
    console.error('  Check DATABASE_URL in .env, and that the database is up and reachable from here.');
    console.error('  If your Docker daemon is remote (`docker context ls`), a container published on');
    console.error("  127.0.0.1 is bound to the daemon host's loopback. Set POSTGRES_BIND=0.0.0.0 and");
    console.error('  re-run `npm run db:up`.');
    process.exit(1);
  }
  throw error;
}

// Migrations run at boot so `docker compose up` on a fresh volume is the whole
// install. They are idempotent; a container restart is a no-op.
await migrate(db, { migrationsFolder: join(__dirname, '../../db/drizzle') });

// The environment's provider is passed here and nowhere else: the plugin keeps its row in step with it.
const pinned = oidcConfig();
// After migrate, and before the auth instance: a pairing kept the old way moves to the
// providers table, so the pairing plugin trusts it from the first request.
const pairing = await movePairing(db, { hasEnvProvider: pinned !== null });
if (pairing.move === PairingMove.Moved) {
  console.log(`[sso] moved the paired OIDC provider to the providers table as "${pairing.providerId}"`);
} else if (pairing.move === PairingMove.Dropped) {
  console.warn(
    `[sso] the paired OIDC provider could not be moved, so it is unpaired: ${pairing.reason} Pair it again.`,
  );
} else if (pairing.move === PairingMove.Deferred) {
  console.warn(
    `[sso] the paired OIDC provider could not be moved yet (${pairing.reason}); trying again at the next start.`,
  );
}
const auth = createAuth(db, { pinned, startedAt });
// Building the instance reads nothing. The pairing plugin writes the environment's provider and reads the
// providers table at its first request, so this one does it now: a bad table, or a clashing `oidc` row,
// stops the boot here rather than surfacing on the first sign-in.
const { providers } = await auth.api.listOidcProviders({ headers: new Headers() });
const isUnclaimed = (await hasUsers(db)) === false;
const app = await createApp({
  db,
  auth,
  allowedOrigins: allowedOrigins(),
  trustProxy: trustProxy(),
  mcp: mcpEnabled(),
  staticDir: join(__dirname, '../../app/dist'),
});

const server = app.listen(port(), LISTEN_HOST, () => {
  console.log(`[boot] Ethos ready at http://localhost:${port()}`);
  console.log(`[boot] GraphQL at http://localhost:${port()}/graphql`);
  if (pinned !== null) {
    // The redirect URI is the one thing the operator has to copy into the provider, exactly. It moved with
    // the switch to @better-auth/sso, from /api/auth/callback/oidc, so a provider set up before refuses it.
    console.log(
      `[sso] sign-in with ${pinned.name} (${pinned.issuer}); register this redirect URI at the provider: ${oidcRedirectUri()}`,
    );
  }
  if (providers.length > 0) {
    console.log(`[auth] the OIDC providers' access tokens for ${oidcApiAudience()} are accepted as a bearer`);
  }
  if (isUnclaimed) {
    const endsAt = auth.setupWindow.endsAt.toISOString();
    console.log(`[sso] the instance has no accounts: a provider can be paired from the login page until ${endsAt}`);
  }
  if (secureLocalNet()) {
    console.warn('[auth] SECURE_LOCAL_NET is on: any email address signs in without a link. Private networks only.');
  } else if (smtpConfigured() === false && providers.length === 0) {
    console.warn(
      '[auth] Nobody can sign in: set SMTP_URL to email sign-in links, set OIDC_ISSUER or pair a provider from the sign-in page, or SECURE_LOCAL_NET on a private network.',
    );
  }
});

stopOnSignals(server, { after: closeDatabase });
