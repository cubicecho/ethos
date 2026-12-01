import { resolve } from 'node:path';
import { checkPostgresVersion } from '@cubicecho/server-kit/testing';

// Compose, CI and PGlite each name a Postgres major, and nothing else compares them.
checkPostgresVersion({ root: resolve(import.meta.dirname, '../../../..') });
