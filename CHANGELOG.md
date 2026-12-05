# [9.1.0](https://github.com/cubicecho/ethos/compare/v9.0.0...v9.1.0) (2026-12-05)

### Features

* serve /mcp on MCP SDK v2 through @cubicecho/mcp-host ([6b71472](https://github.com/cubicecho/ethos/commit/6b714723db2a7971f9ddffc908e0a74d2561d121))

# [9.0.0](https://github.com/cubicecho/ethos/compare/v8.0.0...v9.0.0) (2026-12-01)

* feat!: UUIDv7 ids, and the database boot from server-kit ([508225b](https://github.com/cubicecho/ethos/commit/508225bc47569ce90c93ecd2f978d94410859495))

### BREAKING CHANGES

* Postgres 18 is required. The server stops at boot on an older
  one, with nothing changed. See "Upgrading from Postgres 17" in the README.

# [8.0.0](https://github.com/cubicecho/ethos/compare/v7.0.1...v8.0.0) (2026-12-01)

* feat!: run on Postgres 18 ([2fa174a](https://github.com/cubicecho/ethos/commit/2fa174a5e542abd03645514858b12f1e42b68b3e))

### BREAKING CHANGES

* a deployment on the compose file upgrades its Postgres 17
  volume first. See "Upgrading from Postgres 17" in the README.

## [7.0.1](https://github.com/cubicecho/ethos/compare/v7.0.0...v7.0.1) (2026-12-01)

### Bug Fixes

* run on server-kit, and limit pairing ([acfd647](https://github.com/cubicecho/ethos/commit/acfd647cc10c01c85ceb24ca8e5b080ca758bf56)), closes [#50](https://github.com/cubicecho/ethos/issues/50) [#51](https://github.com/cubicecho/ethos/issues/51) [#52](https://github.com/cubicecho/ethos/issues/52) [#53](https://github.com/cubicecho/ethos/issues/53)

# [7.0.0](https://github.com/cubicecho/ethos/compare/v6.0.0...v7.0.0) (2026-12-01)

* feat!: take days as Date, on drizzle rc.5 and drizzle-graphql 19 ([afb96fe](https://github.com/cubicecho/ethos/commit/afb96fe8a96fe717bb42c56b76b9a0aed0539fc2))

### BREAKING CHANGES

* a client that declares a day variable as String declares it
  as Date. The min and max aggregates no longer carry ids.

# [6.0.0](https://github.com/cubicecho/ethos/compare/v5.4.0...v6.0.0) (2026-11-29)

* feat!: sign in through OIDC providers kept by the pairing plugin ([d4a8343](https://github.com/cubicecho/ethos/commit/d4a8343d63fe170305d733549ee8960d07204888))

### Features

* **db:** sso_providers and sso_device_clients tables for OIDC providers ([737964f](https://github.com/cubicecho/ethos/commit/737964f21532b2c04d4c37ea77b45e3a22d4e584))

### BREAKING CHANGES

* the environment provider's redirect URI moves from
  <SERVER_URL>/api/auth/callback/oidc to <SERVER_URL>/api/auth/sso/callback/oidc,
  which has to be registered at the provider; the server logs it at boot. And
  OIDC_ISSUER now needs OIDC_CLIENT_SECRET: @better-auth/sso has no public
  clients, so preflight refuses an issuer without one. The device client for
  device apps stays public.

# [5.4.0](https://github.com/cubicecho/ethos/compare/v5.3.0...v5.4.0) (2026-11-16)

### Features

* per-day amounts for habits ([0d4ec86](https://github.com/cubicecho/ethos/commit/0d4ec866d171b8c2dd836aa7436d2ec8eb3d0289))

# [5.3.0](https://github.com/cubicecho/ethos/compare/v5.2.1...v5.3.0) (2026-11-16)

### Features

* API keys for other programs to call Ethos ([46e934b](https://github.com/cubicecho/ethos/commit/46e934b6e80414545793fd33fb121779b46cc2e8)), closes [#22](https://github.com/cubicecho/ethos/issues/22)
* **auth:** accept OIDC provider access tokens as a person's bearer ([d8fe7c0](https://github.com/cubicecho/ethos/commit/d8fe7c04214a29a7d86531981079ab8604d48920))
* **sso:** register a device client when pairing with a provider ([39ff96a](https://github.com/cubicecho/ethos/commit/39ff96ae3fe9ad6d9f51a67fc559e4627b3142be))

## [5.2.1](https://github.com/cubicecho/ethos/compare/v5.2.0...v5.2.1) (2026-11-09)


### Bug Fixes

* **app:** reinstall cubeui segmented for the 40px strip, and drop the touchTarget workaround ([7da0c42](https://github.com/cubicecho/ethos/commit/7da0c4279d47860db9f62ae8df231847180ead65)), closes [cubeui#540](https://github.com/cubeui/issues/540) [cubeui#541](https://github.com/cubeui/issues/541)

# [5.2.0](https://github.com/cubicecho/ethos/compare/v5.1.1...v5.2.0) (2026-10-20)


### Features

* hide the email sign-in when the instance cannot use it ([51b4a34](https://github.com/cubicecho/ethos/commit/51b4a342e0e1001d3da4538ae53b92e613ad4b70))

## [5.1.1](https://github.com/cubicecho/ethos/compare/v5.1.0...v5.1.1) (2026-10-19)


### Bug Fixes

* stop charging __typename against the query cost limit ([46c4f59](https://github.com/cubicecho/ethos/commit/46c4f590957980332d6cb5876c82b36acf465f60))

# [5.1.0](https://github.com/cubicecho/ethos/compare/v5.0.0...v5.1.0) (2026-10-17)


### Features

* create the database at boot when Postgres is up without it ([384b818](https://github.com/cubicecho/ethos/commit/384b8180dcfc5538682b22ce604c91abb0c6ccae))

# [5.0.0](https://github.com/cubicecho/ethos/compare/v4.1.0...v5.0.0) (2026-10-17)


* feat!: serve better-auth's endpoints through @cubicecho/graphql-better-auth ([1770410](https://github.com/cubicecho/ethos/commit/17704102d9840f894c0723b61ed5b565b0b804fe))


### BREAKING CHANGES

* requestSignIn is signInMagicLink (`{ status token userId }`
instead of `{ sent session { token userId } }`), verifyMagicLink is
magicLinkVerify (`userId` is `user { id }`), and signOut returns
`{ success }` instead of a Boolean.

# [4.1.0](https://github.com/cubicecho/ethos/compare/v4.0.0...v4.1.0) (2026-10-17)


### Features

* sign in through an OpenID Connect provider, paired from the app ([6df193a](https://github.com/cubicecho/ethos/commit/6df193a9c50a40ce40506bcc7257fe3067cd8fe1))

# [4.0.0](https://github.com/cubicecho/ethos/compare/v3.3.1...v4.0.0) (2026-10-10)


* feat!: remove streaks and the period rate ([14d686e](https://github.com/cubicecho/ethos/commit/14d686e085918de6f922cfb9018b346efecfe5dd)), closes [#5](https://github.com/cubicecho/ethos/issues/5)


### BREAKING CHANGES

* the GraphQL fields `Habit.streak`, `Habit.longestStreak`
and `HabitPeriod.rate` are removed. A client selecting any of them is
refused by validation.

## [3.3.1](https://github.com/cubicecho/ethos/compare/v3.3.0...v3.3.1) (2026-10-10)


### Bug Fixes

* **app:** say which square is today in its label ([39ef7ec](https://github.com/cubicecho/ethos/commit/39ef7ec3417a523286eba21d3137eda393b4963e))

# [3.3.0](https://github.com/cubicecho/ethos/compare/v3.2.0...v3.3.0) (2026-10-10)


### Features

* serve a read-only MCP endpoint ([5439d72](https://github.com/cubicecho/ethos/commit/5439d7252c64fcfef7392177f58f6c83a8977895)), closes [#8](https://github.com/cubicecho/ethos/issues/8)

# [3.2.0](https://github.com/cubicecho/ethos/compare/v3.1.0...v3.2.0) (2026-10-10)


### Features

* keep a day as a smaller version ([736d24e](https://github.com/cubicecho/ethos/commit/736d24e0f8132954e6ea1f0dae79f969ae66d714))

# [3.1.0](https://github.com/cubicecho/ethos/compare/v3.0.0...v3.1.0) (2026-10-10)


### Features

* give a habit an optional cue ([8095992](https://github.com/cubicecho/ethos/commit/80959922681efaa5e39bb168ef3dd61b90b8e770)), closes [#4](https://github.com/cubicecho/ethos/issues/4)

# [3.0.0](https://github.com/cubicecho/ethos/compare/v2.0.0...v3.0.0) (2026-10-10)


* feat!: sign in with better-auth ([5dc2d10](https://github.com/cubicecho/ethos/commit/5dc2d102dd8991f637acf4a17dc4de10c0661666)), closes [#13](https://github.com/cubicecho/ethos/issues/13)


### BREAKING CHANGES

* JWT_SECRET is replaced by BETTER_AUTH_SECRET.
AUTH_MAGIC_LINK and EXPOSE_MAGIC_LINK are removed: set SMTP_URL to email
sign-in links, or SECURE_LOCAL_NET=true on a private network. The
requestMagicLink mutation is replaced by requestSignIn, and
verifyMagicLink no longer accepts the old tokens. Existing sessions are
not carried over, so everyone signs in once more.

# [2.0.0](https://github.com/cubicecho/ethos/compare/v1.2.0...v2.0.0) (2026-10-10)


* feat!: serve on port 3000 by default ([e52e565](https://github.com/cubicecho/ethos/commit/e52e5650a28a77615666856a2521fd03594fc66b)), closes [#14](https://github.com/cubicecho/ethos/issues/14)


### BREAKING CHANGES

* the image listens on 3000, not 3006. A compose file that
maps "3006:3006" without setting PORT must either map to 3000
("3006:3000" keeps the same address) or set PORT=3006 in the service's
environment. APP_URL's default follows the port, so set APP_URL if the
instance is reached on any other address.

# [1.2.0](https://github.com/cubicecho/ethos/compare/v1.1.3...v1.2.0) (2026-10-10)


### Bug Fixes

* **app:** load the root .env for the Expo dev server ([6d755a0](https://github.com/cubicecho/ethos/commit/6d755a0eef8a4d8ca918f4894f59f3392eebda57))


### Features

* **app:** add a week and month overview of every habit ([3b76dcd](https://github.com/cubicecho/ethos/commit/3b76dcd661a4fb3a5d01896ee6a0dcd9a6f95fa5))

## [1.1.3](https://github.com/cubicecho/ethos/compare/v1.1.2...v1.1.3) (2026-10-10)


### Performance Improvements

* **test:** share one database per test file and run on threads ([baa6247](https://github.com/cubicecho/ethos/commit/baa6247359147a2ef59501f71477396191751356))

## [1.1.2](https://github.com/cubicecho/ethos/compare/v1.1.1...v1.1.2) (2026-10-07)


### Bug Fixes

* **db:** name the unique on users.email, check entry status, stamp users.updatedAt ([07e9d6a](https://github.com/cubicecho/ethos/commit/07e9d6a1b23687f9cf1c7b5f7f371b50c94a90e9))

## [1.1.1](https://github.com/cubicecho/ethos/compare/v1.1.0...v1.1.1) (2026-10-07)


### Bug Fixes

* **docker:** the image runs as node, not root ([25f5630](https://github.com/cubicecho/ethos/commit/25f5630b8b4b62d9341d668cb86c9ef31aedc0c0))

# [1.1.0](https://github.com/cubicecho/ethos/compare/v1.0.0...v1.1.0) (2026-10-07)


### Bug Fixes

* **app:** a day square shows keyboard focus ([075df53](https://github.com/cubicecho/ethos/commit/075df5390f728ee950edf3abac64fa7f24704566))
* **app:** announce a failed sign-in, and put the footer links in a landmark ([a25c63d](https://github.com/cubicecho/ethos/commit/a25c63d874e336fb80a51c4aae01c7d3c8f12fda))
* **app:** settings says when the account failed to load ([929c9dc](https://github.com/cubicecho/ethos/commit/929c9dc1a93a582fd0d76dfb6e1605d721cb9a1d))
* **server:** a failed account insert is the server's error, not an uncoded GraphQLError ([f339ab9](https://github.com/cubicecho/ethos/commit/f339ab9dc9ac4d0f2d9239b83be6464daa0e69b5))


### Features

* /healthz reports the database and the version ([7304a36](https://github.com/cubicecho/ethos/commit/7304a36bb91448faf880b0d938c24f1a3ec3c584))
* limits on what one GraphQL request may ask for ([1304efd](https://github.com/cubicecho/ethos/commit/1304efdefddfd29d4b14d18e5c3eeb1595427656))
* one sign-in throttle for both mutations, by address and client IP ([8f2bb1e](https://github.com/cubicecho/ethos/commit/8f2bb1e3a043a5edb6b61b7a494351d78b81eb59))
* production refuses a weak JWT_SECRET, and CORS names its origins ([2b0fc31](https://github.com/cubicecho/ethos/commit/2b0fc31691c67c307b5b3d6ee37299746f4e1881))
* wait for Postgres at boot, and stop cleanly on a signal ([63afc6a](https://github.com/cubicecho/ethos/commit/63afc6a4c8aee4a9f6deee555544fff310140599))

# 1.0.0 (2026-10-07)


### Bug Fixes

* **dev:** work when the Docker daemon is another machine, and serve the app on 3000 ([578b181](https://github.com/cubicecho/ethos/commit/578b1810d28f2d50ee0c7c9d53a213cf106fa119))


### Features

* a self-hostable habit tracker ([bb489cb](https://github.com/cubicecho/ethos/commit/bb489cb8825d0a3985d427947891b92d643953eb))
