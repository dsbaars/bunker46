# Bunker46

<p align="center">
  <img src="apps/web/public/logo.webp" alt="Bunker46" width="80" />
</p>

[![CI](https://github.com/bunker46/bunker46/actions/workflows/ci.yml/badge.svg)](https://github.com/bunker46/bunker46/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue)](https://www.typescriptlang.org/)
[![Vue](https://img.shields.io/badge/Vue-3.5-brightgreen)](https://vuejs.org/)
[![Node](https://img.shields.io/badge/Node-26+-green)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-12+-orange)](https://pnpm.io/)
[![License](https://img.shields.io/github/license/bunker46/bunker46)](LICENSE)

A modern, secure NIP-46 Nsec Bunker management tool built with TypeScript.

## Screenshots

| Login                                                                | Dashboard                                                                        |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [![Login](docs/screenshots/login.webp)](docs/screenshots/login.webp) | [![Dashboard](docs/screenshots/dashboard.webp)](docs/screenshots/dashboard.webp) |

| Connections                                                                            | Keys                                                              |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [![Connections](docs/screenshots/connections.webp)](docs/screenshots/connections.webp) | [![Keys](docs/screenshots/keys.webp)](docs/screenshots/keys.webp) |

Screenshots are captured with Playwright (WebP). The connections screenshot uses mocked API data. To regenerate: run `pnpm dev` in one terminal, then `pnpm run e2e:screenshots`.

## Stack

| Layer        | Technology                                                                   |
| ------------ | ---------------------------------------------------------------------------- |
| **Frontend** | Vue 3, Vite 8, Tailwind CSS v4, shadcn-vue, nanostores, localforage          |
| **Backend**  | NestJS 12, Fastify, Prisma ORM 7 (driver adapter), nostr-tools               |
| **Database** | PostgreSQL 17                                                                |
| **Auth**     | JWT + Argon2, TOTP (otplib), WebAuthn/Passkeys (@simplewebauthn)             |
| **Testing**  | Vitest, Playwright, eslint-plugin-security                                   |
| **Infra**    | Docker, Docker Compose, Node 26, pnpm 12, Redis (optional, for live updates) |

## Architecture

```
bunker46/
├── apps/
│   ├── server/          # NestJS + Fastify backend
│   │   ├── src/
│   │   │   ├── auth/    # JWT, TOTP, WebAuthn, session management
│   │   │   ├── bunker/  # NIP-46 RPC handler, relay pool, URI parsing
│   │   │   ├── connections/ # CRUD for bunker connections & permissions
│   │   │   ├── events/  # Redis pub/sub, SSE stream (live dashboard/connections)
│   │   │   ├── logging/ # Signing logs & dashboard stats
│   │   │   ├── users/   # User management
│   │   │   ├── prisma/  # Database service
│   │   │   └── common/  # Encryption, guards, interceptors
│   │   └── prisma/      # Schema & migrations
│   └── web/             # Vue 3 SPA
│       ├── src/
│       │   ├── components/ # UI components (shadcn-style)
│       │   ├── views/     # Route views
│       │   ├── stores/    # nanostores + localforage
│       │   ├── router/    # Vue Router
│       │   └── lib/       # API client, utilities
│       └── e2e/          # Playwright E2E tests
├── packages/
│   ├── shared-types/    # Zod schemas & TypeScript types
│   ├── config/          # Environment config & constants
│   ├── tsconfig/        # Shared TypeScript configs
│   └── eslint-config/   # Shared ESLint configs
├── docker-compose.yml   # Production Docker Compose (builds from source)
├── docker-compose.ghcr.yml # Production Docker Compose with prebuilt images
└── docker-compose.dev.yml # Dev services (DB, Redis)
```

## Quick Start

### Prerequisites

- Node.js >= 26
- pnpm >= 12
- Docker & Docker Compose (for database)

### Development

```bash
# Install dependencies
pnpm install

# Start database services
docker compose -f docker-compose.dev.yml up -d

# Copy environment config
cp .env.example .env
# Optional: set REDIS_URL=redis://localhost:6379 in .env for live dashboard/connections updates
# Optional: set ALLOW_REGISTRATION=false to disable new user sign-ups (backend returns 403; frontend hides register link)
# Optional: set TRUST_PROXY=true when the API is behind a reverse proxy (e.g. Caddy) so session IPs and rate limiting use the real client IP

# Generate Prisma client (required; runs automatically on pnpm install) & run migrations
pnpm db:generate
pnpm db:migrate
# Optional: seed the database (Prisma 7 does not auto-seed after migrate)
# pnpm --filter @bunker46/server run db:seed

# Start dev servers (backend + frontend)
pnpm dev
```

The frontend will be available at `http://localhost:5173` and the API at `http://localhost:3000`. With Redis running and `REDIS_URL` set, the dashboard and connections list refresh automatically when activity occurs.

If ports 3000 or 5173 are already in use (e.g. a previous dev run didn’t exit cleanly), free them and restart:

```bash
pnpm kill-port
pnpm dev
```

### Testing

```bash
# Run all unit/integration tests
pnpm test

# Run with coverage
pnpm test:coverage

# Run E2E tests (Playwright; starts full stack from repo root so API works)
pnpm e2e

# If you already have `pnpm dev` running, reuse it to avoid port conflicts:
# CI= pnpm e2e

# Run E2E with UI
pnpm e2e:ui

# When the server is started by Playwright (pnpm dev), rate limiting is skipped for localhost in non-production so E2E does not hit limits. For E2E_USE_PREVIEW, start the server yourself; localhost requests are also skipped when NODE_ENV is not production.
# Lint (includes security rules)
pnpm lint

# Security-specific lint
pnpm lint:security
```

### Production (Docker)

`docker-compose.yml` is the production example. It is **secure by default**: it has no fallback
secrets and does not publish the database/Redis ports to the host, so it will refuse to start until
you provide strong secrets.

It builds the images from source. That is the recommended way to run Bunker46: it holds your private
keys, and this way you run exactly the code you checked out. If you would rather not build, use the
[prebuilt images](#prebuilt-images).

```bash
# 1. Generate strong secrets and write them to a .env next to docker-compose.yml
cat > .env <<EOF
JWT_SECRET=$(openssl rand -base64 48)
JWT_REFRESH_SECRET=$(openssl rand -base64 48)
ENCRYPTION_KEY=$(openssl rand -base64 48)
# Set these to your real public origin:
CORS_ORIGINS=https://bunker.example.com
WEBAUTHN_RP_ID=bunker.example.com
WEBAUTHN_ORIGIN=https://bunker.example.com
EOF

# 2. Build and run all services
docker compose up --build

# 3. Access the application (front it with TLS via your reverse proxy)
open http://localhost:8080
```

> ⚠️ `ENCRYPTION_KEY` protects the stored Nostr private keys. If you lose or change it, existing
> encrypted keys can no longer be decrypted. Back it up and rotate deliberately.

#### Prebuilt images

Each release is published to the GitHub Container Registry for `linux/amd64` and `linux/arm64`, as
`ghcr.io/bunker46/bunker46-server` and `ghcr.io/bunker46/bunker46-web`. You do not need to clone the
repository; `docker-compose.ghcr.yml` and a `.env` are enough:

```bash
# 1. Download the compose file into an empty directory
mkdir bunker46 && cd bunker46
curl -fLO https://raw.githubusercontent.com/bunker46/bunker46/main/docker-compose.ghcr.yml

# 2. Create the .env as in step 1 above

# 3. Pull and start all services
docker compose -f docker-compose.ghcr.yml up -d
```

Set `BUNKER46_VERSION` in `.env` to choose the image tag:

| Tag      | Contents                                                  |
| -------- | --------------------------------------------------------- |
| `latest` | The latest release (default)                              |
| `1.2.3`  | Exactly that release; `1.2` follows its patch releases    |
| `edge`   | The current `main` branch, may contain unreleased changes |

To update, back up the database first, because the server applies database migrations when it starts:

```bash
docker compose -f docker-compose.ghcr.yml exec -T db pg_dump -U bunker46 bunker46 > backup.sql
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

#### Moving from `ghcr.io/dsbaars`

Up to 0.2.0 the images were published as `ghcr.io/dsbaars/bunker46-server` and
`ghcr.io/dsbaars/bunker46-web`. Those stay available but get no more updates, and their `latest` stays
at 0.2.0. To keep getting updates, in the directory with your `.env`:

1. Back up the database, as shown above.
2. Download the new `docker-compose.ghcr.yml` with the `curl` command above. If you changed the file,
   replace `ghcr.io/dsbaars/` with `ghcr.io/bunker46/` in the two `image:` lines instead.
3. If `BUNKER46_VERSION` in `.env` is `0.2.0` or older, remove it or set it to `0.2.1` or newer. The
   new location does not have the older versions.
4. Run the `pull` and `up -d` commands above.

Your `.env` and the database volume stay the same, as long as you use the same directory.

#### Verifying the images

CI signs the build provenance of every image. To check that a release was built by this repository's
workflow from its version tag, run this with [cosign](https://docs.sigstore.dev/cosign/system_config/installation/)
3 and `jq` installed:

```bash
VERSION=0.2.3 # full version, not latest

for app in server web; do
  image=ghcr.io/bunker46/bunker46-$app
  index=$(docker buildx imagetools inspect --raw "$image:$VERSION")
  for digest in $(echo "$index" | jq -r '.manifests[] | select(.platform.os == "linux") | .digest'); do
    provenance=$(echo "$index" | jq -r --arg d "$digest" \
      '.manifests[] | select(.annotations["vnd.docker.reference.digest"] == $d) | .digest')
    if cosign verify \
      --certificate-oidc-issuer https://token.actions.githubusercontent.com \
      --certificate-identity-regexp '^https://github.com/docker/github-builder/.github/workflows/build.yml@' \
      --certificate-github-workflow-repository bunker46/bunker46 \
      --certificate-github-workflow-ref "refs/tags/v$VERSION" \
      "$image@$provenance" >/dev/null 2>&1 &&
      docker buildx imagetools inspect --raw "$image@$provenance" |
      jq -e --arg d "$digest" '.subject.digest == $d' >/dev/null; then
      echo "OK   $image@$digest"
    else
      echo "FAIL $image@$digest"
    fi
  done
done
```

It prints one line per image and platform; every line must start with `OK`. The signing identity is
Docker's [github-builder](https://github.com/docker/github-builder), the workflow that builds the
images for this repository. For version 0.2.0 and older, replace `bunker46/bunker46` with
`dsbaars/bunker46` in the image name and in `--certificate-github-workflow-repository`.

#### Sharing a Docker network with other apps

The web container sends API requests, including logins, to `server:3000`. If you attach it to a network
where another container is also called `server`, set `API_UPSTREAM` on the `web` service to a name that
is unique there, such as the container name: `API_UPSTREAM=bunker46-server-1:3000`.

#### Which version is running

Settings shows the version and the commit of the server and the web interface, for example to check an
update. The version is the one in `package.json`. The commit comes from the `.git` directory when you
build from source. If you build without that directory, pass the full hash to both images with
`--build-arg GIT_COMMIT=<hash>`; otherwise the commit is shown as unknown.

#### Switching between source and prebuilt images

To switch between building and prebuilt images, run the other compose file from the same directory
with the same `.env`. Both use the same database volume.

**Production deployment checklist:**

- [ ] Strong, unique `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY` (not the dev placeholders — the server refuses to start with them when `NODE_ENV=production`)
- [ ] TLS terminated by a reverse proxy (Caddy/Nginx); only the web/proxy entrypoint is exposed publicly
- [ ] `TRUST_PROXY=true` set **only** when the app is reachable solely through that trusted proxy
- [ ] `CORS_ORIGINS`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN` set to your real public origin
- [ ] `ALLOW_REGISTRATION` left disabled (default) unless you intend open sign-ups; the first account can still be created on first run
- [ ] Postgres/Redis not published to the host (default) — reachable only over the internal Docker network
- [ ] Database backups and a tested restore procedure in place

When running behind a reverse proxy (e.g. Caddy, Nginx), set `TRUST_PROXY=true` (or `1` / `yes`) in the server environment so that session IPs and throttling use the client IP from `X-Forwarded-For`. Only enable this when the app is only reachable through a trusted proxy.

`true` trusts proxies on a loopback or private address, which includes the bundled web container. The client IP is the last address in the chain that is not a trusted proxy, so your proxy must add the address of the client to `X-Forwarded-For` or replace the header with it. If one of your proxies has a public address, such as a CDN, list all proxies instead, as IP addresses and CIDR ranges: `TRUST_PROXY=loopback,uniquelocal,203.0.113.0/24`.

## Languages

The web interface is available in English, Dutch, German, French and Spanish. It follows the browser
until you choose a language on the sign-in page or under Settings. A text without a translation is
shown in English.

The texts are in `apps/web/src/locales`, and `en.json` is the source. To add a language:

1. Add its code to `LANGUAGES` in `packages/shared-types/src/language.ts`.
2. Copy `en.json` to `<code>.json` and translate it. Keep `{names}` between braces and the names of
   methods such as `sign_event` as they are. A text with `{n}` can have a singular and a plural form,
   separated by `|`.
3. Add the language to the lists in `apps/web/src/i18n/index.ts` and `locales.spec.ts`. TypeScript
   reports the ones you miss.

## NIP-46 Implementation

This tool implements the full [NIP-46 Nostr Remote Signing](https://nips.nostr.com/46) specification:

- **URI Support**: Parse and generate both `bunker://` and `nostrconnect://` URIs
- **All RPC Methods**: `connect`, `sign_event`, `ping`, `get_public_key`, `nip04_encrypt/decrypt`, `nip44_encrypt/decrypt`, `switch_relays`, `logout` (removes the connection). Unsupported methods get an error reply
- **Fine-grained Permissions**: Per-connection method and event-kind restrictions, enforced default-deny (a connection with no permissions can sign/decrypt nothing). You choose the permissions when you create a connection, starting from a conservative default set (common signing kinds, no decryption) or, for a `nostrconnect://` URI, from what the app asks for. Whatever a client asks for later, in its `connect` request or by using a method it has no permission for, waits for your approval in the dashboard, where you can also change the permissions of any connection at any time.
- **NIP-44 Encryption**: All communication encrypted using NIP-44
- **Auth Challenges**: Support for out-of-band authentication
- **Relay Management**: Configurable relays per account and per connection, applied without a restart, with automatic reconnection
- **Relay Status**: Shows per relay whether the bunker can listen there, when it was last checked and last seen online, with a test button
- **Relay Authentication**: Logs in with the signer key on relays that require [NIP-42](https://nips.nostr.com/42) AUTH
- **Shared Relay Connections**: Your keys share one connection per relay by default; turn this off under Settings → Relays. Relays that require a login always get a connection per key

## Security

- Private keys (nsecs) are encrypted at rest using AES-256-GCM
- Passwords hashed with Argon2
- 2FA via TOTP with one-time recovery codes, and WebAuthn/Passkeys. Changing them requires the current password
- JWT with short-lived access tokens, renewed automatically with a rotating refresh token in an HTTP-only cookie
- **Session management**: list active sessions (with IP and user-agent), revoke a session, or log out all other sessions
- Requests from relays that are more than 10 minutes old are ignored, so that they cannot be repeated
- Content Security Policy for the web interface
- HTTP-only secure cookies option
- Security ESLint rules enforced
- Non-root Docker containers

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

**CORS / CSRF:** Keep `CORS_ORIGINS` strict: use explicit origins (e.g. `http://localhost:5173` or your frontend URL), never `*` when credentials are used. Avoid overly broad origins to reduce cross-site request risk; consider SameSite cookie attributes and CSRF tokens for critical state-changing actions.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Dependencies

To check for outdated packages across the monorepo:

```bash
pnpm outdated -r
```

The monorepo tracks current major versions (NestJS 12, TypeScript 6, Vite 8, Prisma 7, Vitest 5, Vue Router 5, Zod 4). Run `pnpm outdated -r` periodically and upgrade deliberately, running the full test suite after each bump.

## License

MIT
