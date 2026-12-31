# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `SECURITY.md` with how to report a vulnerability, and this changelog.
- README: how to verify the signature of the prebuilt images.

## [0.1.0] - 2026-12-31

First tagged release. Until now Bunker46 was only available as the `main` branch.

### Added

- NIP-46 remote signing with `bunker://` and `nostrconnect://` URIs, for multiple users and multiple
  keys.
- Permissions per connection, by method and event kind. A request without permission is denied and can
  be approved in the dashboard afterwards.
- Login with a password, TOTP and passkeys, and an overview of active sessions.
- Dashboard with live updates, charts and a signing log that outlives deleted connections.
- Relays per account and per connection, applied without a restart, with a status and a test button per
  relay.
- Relay connections shared between keys, with a setting to turn this off, and login on relays that
  require NIP-42.
- Prebuilt images for `linux/amd64` and `linux/arm64` on GHCR, with `docker-compose.ghcr.yml` to run
  them. Building from source stays the recommended way.

### Upgrading from an earlier `main`

- Back up the database first. The server applies the migrations when it starts.
- A database that the Docker image created before 24 June 2026 has no migration history and must be
  baselined once, with `pnpm db:baseline-legacy`.
- Relays on a private network, including Tailscale addresses and host names that point to one, are now
  refused.
- `docker-compose.yml` now passes `TRUST_PROXY` to the server. A value that was already in `.env` had no
  effect before and takes effect now.

[Unreleased]: https://github.com/dsbaars/bunker46/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dsbaars/bunker46/releases/tag/v0.1.0
