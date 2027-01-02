# Umbrel package

`bunker46/` is the package for the [Umbrel App Store](https://github.com/getumbrel/umbrel-apps). It was
submitted in [getumbrel/umbrel-apps#6998](https://github.com/getumbrel/umbrel-apps/pull/6998) and waits
for review.

## Releasing a new version

Umbrel does not pick up new versions by itself: each one needs a pull request there. Do this after each
release of Bunker46, and right away when it fixes a security problem. Small releases can wait for the
next one.

You need Docker, `gh` (signed in), `cosign` 3 and Chromium for Playwright, and about 10 GB of free disk
space for umbrelOS. Push the version tag, and then run this in a checkout of `main`. The test uses
Playwright and `nostr-tools` from `apps/web`, so install the dependencies first:

```bash
pnpm install
node scripts/umbrel/release.mjs 0.2.4
```

It changes files on this computer only:

1. It waits for the images of this version, and checks that CI built them from its tag.
2. It sets the version, the images and the release notes, here and in a copy of the store. The release
   notes are the summary of the version in `CHANGELOG.md`. Use `--notes <file>` for another text.
3. It stops if Umbrel changed the package in the store, so that those changes are not lost.
4. It runs Umbrel's linter.
5. It tests the update on umbrelOS in a container: it installs the version that is in the store now,
   creates an account, a key, a connection and a passkey, updates, and checks that they all still work.

Then it shows the changes and where the text of the pull request is. Check both, and submit exactly what
was tested with:

```bash
node scripts/umbrel/release.mjs 0.2.4 --submit
```

This pushes a branch to your fork of `umbrel-apps` and opens the pull request. While the app is not in
the store yet, it pushes to the pull request that adds it instead.

Also commit the changes in `bunker46/` to this repository.

To test without preparing a release, run `node scripts/umbrel/test.mjs` for a new installation of this
package, or add `--from-version 0.2.2` for an update from that version.

### Changing more than the version

- Never change the `id`, the names of the services or the labels in `exports.sh`. With another label for
  the encryption key, the existing keys can no longer be read.
- Users can skip versions, so an update has to work from every version that was in the store.
- An update only replaces `docker-compose.yml`, `exports.sh`, `umbrel-app.yml`, `hooks/` and templates.
  A new folder in `data/` needs a hook to create it.
- Run the script with `--use-ours` to bring such changes to the store.
- The images of Postgres and Redis are pinned too, so check them for security updates. For a change
  without a new version of Bunker46, Umbrel uses a version such as `0.2.4-patch.1`; the script does not
  support that yet. A new major version of Postgres needs a migration of the data.

## Known limits

- **Another app can create the first account.** Umbrel's login protects the address in the browser, but
  other apps on the Umbrel can reach the containers directly. Until the first account exists, such an
  app could register it. The owner would notice, because Register is then gone, and there are no keys in
  Bunker46 yet at that point. They would have to reinstall the app.
- **Everyone shares one rate limit.** Umbrel's gateway reports `127.0.0.1` as the address of every
  client, so Bunker46 cannot tell browsers apart. All tabs and devices together get 10 requests per
  minute on each route for registering, logging in and changing the password, and 100 on most other
  routes. Someone who keeps guessing a password can so block logging in for everyone. `TRUST_PROXY`
  does not help, because the address of the browser never reaches the app. The sessions in Settings do
  not show it either.
- **Passkeys need the `.local` address over HTTPS.** With an IP address or over Tor, only the password
  and the authenticator app work.
