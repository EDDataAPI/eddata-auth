# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Updated `@koa/router` to `^16.1.0` and refreshed transitive dependencies in `package-lock.json` (`npm audit` = 0 vulnerabilities).

### Security & Fixed (1.6.0) — Deep Audit OAuth, Cookie & Session Hardening
- **CRITICAL Signed Cookie Verification (`router/auth.js`, `lib/jwt.js`):** Passed `{ signed: true }` to all `ctx.cookies.get()` calls (`auth.state`, `auth.codeVerifier`, `auth.csrfToken`, `auth.jwt`) so Koa actually verifies KeyGrip HMAC signatures.
- **CRITICAL OAuth State & CSRF Bypass Fix (`router/auth.js`):** Replaced raw `!==` checks with non-empty `crypto.timingSafeEqual` comparison (preventing `undefined === undefined` bypasses), added 10-minute TTL on `auth.state`/`auth.codeVerifier`, cleared both cookies in `finally` to prevent replay, used `URLSearchParams` for Frontier redirects, and stopped leaking raw error details in redirect query params.
- **CSRF & Journal Path Injection Fix (`lib/consts.js`, `router/cmdr.js`, `lib/jwt.js`):** Changed cookies from `sameSite: 'none'` to `sameSite: 'lax'` (`secure: isProduction`), pinned JWT `HS256` algorithm and throttled cookie re-signing to once per 24h, and strictly validated `:year/:month/:day` in `/auth/cmdr/journal/:year/:month/:day`.
- **Session Reliability & DB Cleanup (`lib/cmdr.js`, `lib/cron-tasks.js`, `lib/metrics.js`):** Stopped `rotateAccessTokens()` from permanently deleting active user sessions on transient Frontier 5xx/418/timeout errors (deletes only on `invalid_token`/`invalid_grant`/400/401), added `AbortSignal.timeout(15000)` to all Frontier OAuth fetches, added an in-flight mutex + periodic cleanup of expired `cache` and `discord_link_tokens` rows, and hardened `/metrics` with private/loopback socket IP verification.

### Fixed (1.5.2)
- Returned `200 { authenticated: false, preferences: null }` from `GET /auth/preferences` for unauthenticated guests instead of `401 Unauthorized`, eliminating console network errors on guest page loads (`PUT /auth/preferences` still strictly requires authentication).

### Fixed (1.5.1)
- Handled Frontier Companion API HTTP `418 I'm a teapot` (weekly Thursday server maintenance) cleanly in `router/auth.js` by redirecting to `/auth/error?code=maintenance` instead of throwing an unhandled callback error.

### Added (1.5.0) — Server-Side Commander Preferences Sync
- Added `user_preferences` table in `auth.db` (`lib/db/auth-db.js`) and authenticated `GET /auth/preferences` + `PUT /auth/preferences` endpoints (`router/preferences.js`) so signed-in Commanders can persist their HUD theme, default system, landing pad preference, Fleet Carrier toggle, and sound settings across devices.
- Enabled `PUT` in `Access-Control-Allow-Methods` for allowlisted origins in `index.js`.

### Security (1.4.1)
- Added `SECURITY.md` and `.github/dependabot.yml` (npm, docker, github-actions).
- Hardened production `Dockerfile` (`apt-get upgrade -y` and stripped unused global `npm`/`corepack`/`yarn` binaries from the runtime stage to eliminate bundled `node-tar`/`glob`/`minimatch` Trivy CVEs).
- Configured `ignore-unfixed: true` on Trivy image scans in `.github/workflows/docker-build-deploy.yml`.

### Changed (1.4.0) — Node.js 26 Modernization & Cleanup
- Replaced `dotenv` with native Node.js 26 `process.loadEnvFile()` in `lib/consts.js`.
- Modernized `scripts/optimize.js` to run non-blocking `wal_checkpoint(TRUNCATE)` + `PRAGMA optimize` + `ANALYZE` instead of full blocking `VACUUM`.
- Optimized `Dockerfile` to install production dependencies directly (`npm ci --omit=dev`) and run `CMD ["node", "index.js"]`; bumped `engines.node` to `>=26.0.0` and set `ENV npm_config_update_notifier=false` to keep Docker build logs clean.

### Added (1.3.1)
- Included live Frontier CAPI Squadron details (`name`, `tag`, `rank`, `powerName`, `memberCount`, `homeSystem`) in `GET /internal/discord/:discordUserId/profile`.

### Added (1.3.0)
- Added secure Discord ↔ Frontier OAuth2 account linking (`lib/discord-links.js`, `router/discord.js`, `discord_links` & `discord_link_tokens` tables in `auth.db`) reusing the existing Frontier OAuth2 callback.
- Added internal-only (`X-Admin-Token`) endpoints for `eddata-discord`: `POST /internal/discord/link-token`, `GET /internal/discord/:discordUserId/profile`, `GET /internal/discord/:discordUserId/fleetcarrier`, and `DELETE /internal/discord/:discordUserId`.

### Added (1.2.0)
- Added internal-only Prometheus `/metrics` endpoint (`@prometheus-io/client`, `lib/metrics.js`) exposing default Node.js runtime metrics, HTTP request counts/latency per route, rate-limit hits, and error counters.

### Security (1.1.2)
- Enforced fail-fast startup in `NODE_ENV=production` when `EDDATA_SESSION_SECRET`, `EDDATA_AUTH_JWT_SECRET`, or `EDDATA_AUTH_CLIENT_ID` are missing, and removed the outdated hardcoded fallback Client ID (`lib/consts.js`).
- Added explicit `16kb` payload size limits (`formLimit`, `jsonLimit`, `textLimit`) to `koa-bodyparser`.

### Fixed (1.1.2)
- Added `SIGTERM`/`SIGINT` graceful shutdown handling in `index.js` to stop the token rotation cron task, drain HTTP connections, and cleanly close `auth.db` (SQLite WAL).

### Changed (1.1.2)
- Moved `cross-env` to `devDependencies` and removed the obsolete manual `scripts/deploy.js`.

### Fixed (1.1.1)
- Fixed `SyntaxError: Unexpected end of JSON input` in `router/cmdr.js` when Frontier CAPI returns `204 No Content` or an empty body (e.g. `/auth/cmdr/fleetcarrier` for Commanders without a Fleet Carrier).
- Logged expected unauthenticated `401` checks (`No JWT found`) at `debug` level via `pino` instead of spamming full error stack traces.
- Added `AbortSignal.timeout(15000)` to Frontier CAPI requests in `router/cmdr.js`.

### Changed (1.1.0)
- Replaced custom `console` timestamp monkey-patching with `pino` structured logging (`lib/logger.js`).
- Replaced manual HTTP security headers with `koa-helmet` and added per-IP rate limiting via `rate-limiter-flexible` (`RateLimiterMemory`).
- Replaced custom `lib/form-data.js` encoder with built-in `URLSearchParams` in `lib/cmdr.js` and `router/auth.js`.
- Removed duplicate error-handling block in `lib/cmdr.js`.

### Changed
- Switched default domain and cookie domain to `eddata.app` / `.eddata.app`.
- Migrated `Dockerfile` to multi-stage Debian 13 (`node:26-trixie-slim`) without compilers in the production image.
- Updated GitHub Actions workflow to Node.js 26, latest action major versions, `npm audit`, and `aquasecurity/trivy-action@v0.36.0`.
- Tuned SQLite memory pragmas (`cache_size = -16384`, `temp_store = FILE`) for 8GB RAM servers.
- Upgraded dependencies (`better-sqlite3@^13.2.0`, `koa@^3.3.1`, `@koa/router@^15.7.2`, `byte-size@^9.0.2`, `dotenv@^17.4.2`, `node-cron@^4.7.0`).

### Security
- Fixed critical CORS origin reflection vulnerability with `Access-Control-Allow-Credentials: true` by enforcing a strict `EDDATA_ALLOWED_ORIGINS` allowlist.
- Added HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) and `Cache-Control: private, no-store`.
- Resolved all 10 `npm audit` vulnerabilities (including Koa host header injection, `path-to-regexp` ReDoS, `qs` DoS, and `cross-spawn`).
