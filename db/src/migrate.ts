import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseBootError, prepareDatabase } from '@cubicecho/server-kit/db';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db } from './index.ts';

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../drizzle');

try {
  await prepareDatabase(db, {
    url: process.env.DATABASE_URL ?? '',
    isProduction: process.env.NODE_ENV === 'production',
  });
} catch (error) {
  if (error instanceof DatabaseBootError) {
    console.error(`[db] ${error.message}`);
    process.exit(1);
  }
  throw error;
}

// biome-ignore lint/suspicious/noExplicitAny: the driver union is compatible at runtime
await migrate(db as any, { migrationsFolder });

console.log('Migration complete.');
process.exit(0);
