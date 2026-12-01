/** Settings for leaving Postgres. Reaching it is server-kit's `DATABASE_DEFAULTS`. */
export interface PoolSettings {
  /** How long shutdown lets running queries finish before closing on them. */
  closeTimeoutSeconds: number;
}

export const POOL_DEFAULTS: Readonly<PoolSettings> = Object.freeze({
  closeTimeoutSeconds: 5,
});
