# Umbrel package

`bunker46/` is the package for the [Umbrel App Store](https://github.com/getumbrel/umbrel-apps). It is
not submitted yet. See [issue 28](https://github.com/bunker46/bunker46/issues/28).

## Before submitting

The package needs the first release with `API_UPSTREAM` in the web image. Version 0.2.1 and older
ignore that setting and could send logins to another app on the Umbrel. The release must also include
[pull request 49](https://github.com/bunker46/bunker46/pull/49). Without it, the limit of 10 requests
per minute applies to almost every route, and a few open tabs can already reach it. Until the
placeholders are filled in, the package cannot be installed.

1. Publish the release. If it is not 0.2.2, change the version in `umbrel-app.yml` and in both image
   tags.
2. Replace `sha256:TODO` in `docker-compose.yml` with the digest of each image:

   ```bash
   for app in server web; do
     docker buildx imagetools inspect ghcr.io/bunker46/bunker46-$app:0.2.2 | grep '^Digest'
   done
   ```

3. Copy `bunker46/` to a clone of `getumbrel/umbrel-apps` and run
   `npm run lint:apps -- bunker46 --check-images` there.
4. Install it on umbrelOS 2.0 or newer with the
   [testing guide](https://github.com/getumbrel/umbrel-apps/blob/master/.agents/skills/umbrel-test-app/SKILL.md).
   Import a key, sign something, restart the app and check that everything is still there. Also try a
   passkey.
5. Open a pull request with screenshots and the logo, and mention
   [the existing app request](https://github.com/getumbrel/umbrel-apps/issues/5816). Then fill in the
   link of the pull request at `submission` in `umbrel-app.yml`.

Umbrel makes the icon and the gallery. Each new version needs a new pull request there.

## Known limits

Decide about the first one before submitting.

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
