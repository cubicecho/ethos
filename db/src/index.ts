import { connectionOptions } from '@cubicecho/server-kit/db';
import { POOL_DEFAULTS } from './defaults.ts';
import { relations } from './relations.ts';
import * as schema from './schema.ts';

// Ethos is Postgres-only. There is no embedded fallback: a missing DATABASE_URL
// is a misconfiguration, and silently writing to a local file instead would hide
// it until the data mattered.
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Copy .env.example to .env and run `npm run db:up` for a local Postgres.');
}

const isProduction = process.env.NODE_ENV === 'production';

// drizzle-orm 1.0 takes the tables through the relations config built by
// defineRelations, and that config is also what drizzle-graphql reads.
const { drizzle } = await import('drizzle-orm/postgres-js');
// biome-ignore lint/suspicious/noExplicitAny: drizzle-orm 1.0 rc overload resolution
const connection: any = { url: DATABASE_URL, ...connectionOptions(DATABASE_URL, isProduction) };

// biome-ignore lint/suspicious/noExplicitAny: db type varies by driver at runtime; callers cast as needed
export type DB = any;
export const db: DB = drizzle({ connection, relations });

/** Closes the pool, giving running queries `closeTimeoutSeconds` to finish. */
export function closeDatabase(): Promise<void> {
  return db.$client.end({ timeout: POOL_DEFAULTS.closeTimeoutSeconds });
}

export * from './schema.ts';
export { relations, schema };
