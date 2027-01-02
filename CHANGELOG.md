# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2027-01-02

Keeps you signed in while you use the web interface, adds recovery codes for two-factor
authentication, and asks for your password before changes to how you sign in. There is one database
migration, which runs when the server starts. There are no settings to change.

### Added

- Recovery codes for two-factor authentication. You get ten when you turn it on, and each one signs
  you in once without the authenticator app. Settings → Security shows how many are left and makes new
  ones. If you already use two-factor authentication, you have none yet: create them there.
- The web interface sends a Content Security Policy and a Permissions Policy. They limit what a
  malicious script could do and keep the interface out of frames of other sites.

### Changed

- The web interface renews the session by itself, also after the computer was asleep or offline. Until
  now, everything failed after 15 minutes on a page, until you reloaded it. If the session has really
  ended, you go to the sign-in page, and after signing in back to the page you were on.
- Live updates on the dashboard and the connections page continue after a lost connection or a restart
  of the server, and show what happened in between.
- Turning two-factor authentication on or off, creating recovery codes, and adding or removing a
  passkey ask for your current password. Turning it on still ends all your sessions, but the browser
  you do it in stays signed in.
- Signing in with a passkey no longer has a field for a username. Every passkey made with a released
  version works without it.
- A client that asks for its relays with `switch_relays` gets the ones where the bunker listens for it
  now: those of the connection and those of your account. Clients that connected with a `bunker://` URI
  got no answer until now, so they could not follow when you changed your relays.
- A request that is refused because of a missing permission is logged as denied, not as an error.

### Security

- Requests from clients that are more than 10 minutes old, or dated more than 10 minutes ahead, are
  ignored. A relay that keeps requests can no longer have them carried out again after a restart. The
  clocks of the server and of your apps must be right to within 10 minutes.
- The answer to signing in with a username and a passkey, and the time it took to refuse a password, no
  longer tell whether an account exists.
- The event stream only accepts the access token in the `Authorization` header, not in the URL, where
  it could end up in logs. It allows 20 open streams per user.

### Fixed

- Two tabs that renewed the session at the same moment could end with an error and a signed out tab.

### Upgrading

- A migration adds a table for recovery codes and four columns to the sessions. You stay signed in.
- API clients: `GET /api/auth/passkey/register/options` is now a `POST`. That route, and the ones that
  change two-factor authentication or delete a passkey, need the current password as `password` in the
  body. `/api/events/stream` no longer accepts `?access_token=`.

## [0.2.3] - 2027-01-02

Fixes permissions that were requested or stored more than once, and permissions that could get lost or
stay in place when several changes arrived at the same time. There is one database migration, which
runs when the server starts. There are no settings to change.

### Fixed

- A client that asks for its permissions on every connect no longer leaves a new permission request
  each time for a permission without a kind, such as `nip44_encrypt`, that it already has. Approving
  such a request no longer stores the permission a second time. This also holds for requests that
  arrive at the same time.
- Saving a list of permissions that names the same permission twice no longer removes all of the
  connection's permissions with an error. It is stored once, also when a connection is created.
- Saving permissions while the client is sending requests can no longer leave the connection with
  only a pending request instead of its permissions. A request the client sends while a connection
  is being created no longer stays pending for a permission the operator chose.
- Saving permissions twice in quick succession no longer leaves permissions from the first save in
  place, also when the second one is "Revoke all". The last save wins. The same goes for "Revoke all"
  while a permission request is being approved. The connection page waits for a change to be saved
  before it accepts the next one.

### Upgrading

- A migration removes permissions that are stored more than once, keeping one per connection,
  method and kind: the granted one if there is one. It then makes the database refuse such
  duplicates, also for permissions without a kind.

## [0.2.2] - 2027-01-01

Fixes two problems and makes it easier to run Bunker46 on platforms such as Umbrel and StartOS. There
are no database migrations and no settings to change when you upgrade.

### Added

- The web image has a setting `API_UPSTREAM` with the address of the server, `server:3000` by default.
  Set it when the containers share a Docker network with other apps, where the name `server` may not be
  unique.

### Fixed

- When two accounts have the same key, a revoked connection in one account no longer blocks the
  connection of the same app in the other account, or a new `bunker://` URI for it. This went wrong
  since 0.1.0.
- The limit of 10 requests per minute for logging in applied to almost every other route as well. With
  several tabs or devices behind one IP address, the web interface could get "too many requests"
  errors. It now only applies to registering, logging in and changing the password. Other routes allow
  100 requests per minute, and testing a relay still allows 30.

## [0.2.1] - 2027-01-01

Bunker46 moved to its own organization on GitHub, <https://github.com/bunker46>. If you use the
prebuilt images, change your compose file once to keep getting updates. The server and the web
interface work the same as in 0.2.0, and there are no database migrations.

### Changed

- The prebuilt images are published as `ghcr.io/bunker46/bunker46-server` and
  `ghcr.io/bunker46/bunker46-web`. The images under `ghcr.io/dsbaars` stay available but get no more
  updates, and their `latest` stays at 0.2.0.
- Links to the source code, also the one to the running commit in Settings, point to
  `github.com/bunker46/bunker46`. GitHub redirects the old links.

### Upgrading from 0.2.0 or earlier

- Prebuilt images: download the new `docker-compose.ghcr.yml`, or replace `ghcr.io/dsbaars/` with
  `ghcr.io/bunker46/` in your own. If `BUNKER46_VERSION` is set to 0.2.0 or older, remove it or set it
  to 0.2.1 or newer. See "Moving from `ghcr.io/dsbaars`" in the README.
- Building from source: nothing changes. To use the new address in your clone, run
  `git remote set-url origin https://github.com/bunker46/bunker46.git`.

## [0.2.0] - 2027-01-01

Adds the web interface in five languages and your own period on the dashboard. Installations from the
prebuilt images only need the new images; the server updates the database when it starts.

### Added

- Settings shows the version and commit that are running, and warns when the server and the web
  interface differ.
- API: `GET /api/version` returns the version and commit of the server. It requires a login.
- The web interface is available in English, Dutch, German, French and Spanish. It starts in the
  language of the browser. Choose another one on the sign-in page or under Settings.
- Settings: dates can follow your language and region. This is the default for new users. Existing
  users keep the date format they have.
- API: `PATCH /api/users/me/settings` accepts `language`, `GET /api/dashboard/stats` accepts `locale`
  for the chart labels, and many errors have a `code` next to the English message.
- Dashboard: choose your own period with a from and to date, or the last 30 days. The chart shows
  points per hour, day, week or month, depending on the length of the period.
- API: `GET /api/dashboard/stats` and `GET /api/dashboard/activity` accept `range=custom` with `from`
  and `to`.

### Changed

- Development and the Docker images use Node.js 26 and pnpm 12. Building from source needs Node.js 26 or
  newer and pnpm 12 or newer.
- API: `PATCH /api/users/me/settings` refuses unknown date and time formats.
- The period on the dashboard also applies to Recent Activity, which used to show everything.
- "Last 7 days" on the dashboard means today and the 6 days before it, in your own time zone. The
  chart used UTC days, and the totals counted from the current time 7 days ago.

### Fixed

- Registering with a username or password of the wrong length explains what is wrong, instead of
  "Request failed: 400".
- Dashboard: new activity no longer replaces the whole page with a loading message.
- The form for a `nostrconnect://` URI keeps the permissions you chose when the URI changes. A
  permission you removed came back.
- Signing in opens the page you asked for, instead of always the dashboard. A `nostrconnect://` link
  opened from the browser extension was lost when you still had to sign in.

## [0.1.1] - 2026-12-31

Fixes five security problems. Please update, and check the permissions of your existing connections.

### Added

- `SECURITY.md` with how to report a vulnerability, and this changelog.
- README: how to verify the signature of the prebuilt images.
- `TRUST_PROXY` also accepts a list of IP addresses and CIDR ranges.

### Changed

- The form for a `nostrconnect://` URI shows the permissions the app asks for, and you can change them
  before you create the connection.
- `TRUST_PROXY=true` only trusts proxies on a loopback or private address. If one of your proxies has a
  public address, list your proxies instead (see the README). The server refuses to start with a value
  it does not understand.
- API: `POST /api/connections` grants the new `permissions` list. `perms` is now only a request that
  waits for approval.
- API: `POST /api/connections/:id/permissions/approve` requires the list of permissions to approve.

### Security

- A `bunker://` URI generated without any permission no longer gives the client permission to sign
  kinds 0, 1, 3, 4 and 7.
- A `nostrconnect://` URI can no longer get permissions, such as decrypting messages, that were not
  shown when the connection was created.
- "Approve all" only approves the permission requests that are on screen, not those the client sent
  after the page was loaded.
- Requests to sign an event without a valid kind are refused. They could end up as a request to sign
  every kind.
- Enabling TOTP ends all sessions of the account. Older sessions, made without a code, stayed valid.
- With `TRUST_PROXY=true`, a client could choose its own IP address and so avoid the rate limits,
  including the one on TOTP codes.
- After 5 wrong TOTP codes for an account, codes are refused for 15 minutes, whatever the IP address.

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

[Unreleased]: https://github.com/bunker46/bunker46/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/bunker46/bunker46/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/bunker46/bunker46/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/bunker46/bunker46/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/bunker46/bunker46/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/bunker46/bunker46/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/bunker46/bunker46/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/bunker46/bunker46/releases/tag/v0.1.0
