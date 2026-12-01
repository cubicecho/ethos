import { id, timestamps } from '@cubicecho/server-kit/columns';
import { boolean, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name'),
    /** false until a sign-in link has proved the address. better-auth reads and writes it. */
    emailVerified: boolean('email_verified').notNull().default(false),
    /** better-auth's column for a picture. Ethos shows none. */
    image: text('image'),
    /** Whether this account manages the instance: pairs sign-in with an OIDC provider. The first account is. */
    isAdmin: boolean('is_admin').notNull().default(false),
    ...timestamps(),
  },
  (table) => [uniqueIndex('uq_users_email').on(table.email)],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
