import { id, moment, timestamps } from '@cubicecho/server-kit/columns';
import { index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.ts';

/**
 * One way a user signs in at an outside provider. Owned by better-auth, which writes a row the
 * first time someone signs in through the OIDC provider: provider `oidc`, the provider's `sub` as
 * `accountId`. That row is how a provider access token finds its person (server/src/auth/provider-tokens.ts).
 */
export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The user's id at the provider. */
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: moment('access_token_expires_at'),
    refreshTokenExpiresAt: moment('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    ...timestamps(),
  },
  (table) => [index('idx_accounts_user_id').on(table.userId)],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
