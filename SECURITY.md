# Security Policy

## Supported versions

Only the newest [version](https://github.com/bunker46/bunker46/tags) and the `main` branch get security
fixes. The prebuilt images follow them: `latest` is the newest version and `edge` is `main`. Please
check that the problem still exists in one of these before reporting it.

## Reporting a vulnerability

Please **do not** open a public issue or pull request for a security problem. Use one of these
private channels instead:

- **GitHub private vulnerability reporting** (preferred):
  [report a vulnerability](https://github.com/bunker46/bunker46/security/advisories/new)
- **Email:** [barge.lifter843@tupe.top](mailto:barge.lifter843@tupe.top)

A useful report includes:

- the affected version or commit, and how you run it (built from source or prebuilt images, with or
  without a reverse proxy);
- steps to reproduce, or a proof of concept;
- the impact: what an attacker gains, and what they need for it (no account, an account on the same
  server, a connected client, a malicious relay, …);
- a suggested fix, if you have one.

Never include a real private key, `ENCRYPTION_KEY` or database dump in a report.

## What to expect

This project has a single maintainer, so handling is best effort. After receiving a report, I will:

1. acknowledge it and try to reproduce it;
2. keep you informed while I work on a fix;
3. publish a fixed version and a GitHub security advisory, crediting you unless you prefer to stay
   anonymous.

Please give me reasonable time to ship a fix before disclosing the issue publicly.

## Scope

In scope is the server, the web interface and the published images, in particular:

- storage of private keys: their encryption at rest, and anything that exposes a key through the API,
  the logs or the web interface;
- the NIP-46 signer: which client a request is accepted from, connect secrets, and permission
  enforcement per method and event kind;
- separation between users on the same server: their keys, connections, relays and signing logs;
- authentication: passwords, TOTP, passkeys, sessions, refresh tokens and rate limiting;
- server-side connections to relays, such as reaching a private network through a relay URL, and NIP-42
  relay authentication;
- the Docker images, the compose files and the workflow that publishes the images.

Out of scope (please report these to the project concerned):

- NIP-46 clients, including the
  [Bunker46 extension](https://github.com/bunker46/bunker46-extension), which has its own
  [private vulnerability reporting](https://github.com/bunker46/bunker46-extension/security/advisories/new);
- relays, `nostr-tools` and other dependencies, unless the problem lies in how Bunker46 uses them;
- attacks that require an attacker who already controls the server, its database together with
  `ENCRYPTION_KEY`, or the user's browser or operating system;
- settings that weaken the defaults against the advice in the [README](README.md), such as
  `TRUST_PROXY=true` without a trusted proxy.
