import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * The public client for device apps (Home Assistant) that pairing registered beside a provider's own, with the
 * same setup token, when its discovery offered the device flow (server/src/sso/device-client.ts). One row per
 * paired provider at most, keyed by its `sso_providers.provider_id`. No foreign key: the pairing plugin forgets
 * the provider before `afterUnpair` runs, and that hook still has to read the row to delete the client at the
 * provider. The registration access token is a credential, so the table is not in the GraphQL schema.
 */
export const ssoDeviceClients = pgTable('sso_device_clients', {
  providerId: text('provider_id').primaryKey(),
  clientId: text('client_id').notNull(),
  // RFC 7592: what reads the client's grants, and deletes it when the provider is unpaired.
  registrationAccessToken: text('registration_access_token'),
  registrationClientUri: text('registration_client_uri'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A device client row as read. */
export type SsoDeviceClient = typeof ssoDeviceClients.$inferSelect;
