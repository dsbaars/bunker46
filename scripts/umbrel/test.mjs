// Tests the Umbrel package on umbrelOS in a container, through Umbrel's own install, update and
// restart. With an older package it tests the update, without one a new installation.
//
//   node scripts/umbrel/test.mjs [--from-version 0.2.2] [--umbrelos 2.1.1] [--keep]
//
// It uses throwaway accounts and keys, and sends their NIP-46 messages over public relays. Nothing is
// published under a real key. Needs Docker, and Chromium for Playwright.
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { APPS, PACKAGE, ROOT, findDigest, packageVersion, run, setVersion } from './package.mjs';

const APP = 'bunker46';
const ORIGIN = 'https://umbrel.local:4646';
const STORE = '/home/umbrel/umbrel/app-stores/getumbrel-umbrel-apps-github-53f74447';
const TIMEOUT = 20_000;

function within(promise, what, ms = TIMEOUT) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took more than ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function until(check, what, seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`${what} took more than ${seconds} s`);
    await sleep(1000);
  }
}

/** umbrelOS in a container without access to the disks of the host, on random local ports. */
class Umbrel {
  name = `bunker46-umbrel-test-${randomBytes(3).toString('hex')}`;
  password = randomBytes(12).toString('hex');

  constructor(version) {
    this.image = `ghcr.io/getumbrel/umbrelos:${version}`;
  }

  exec(...args) {
    return run('docker', ['exec', this.name, ...args]);
  }

  client(...args) {
    return this.exec('umbreld', 'client', ...args);
  }

  async start() {
    const ports = [80, 443, 2000, 4646].map((port) => `--publish=127.0.0.1::${port}`);
    const dropped = ['SYS_MODULE', 'SYS_RAWIO', 'SYS_TIME', 'SYS_BOOT'];
    run('docker', ['volume', 'create', this.name]);
    run('docker', [
      ...['run', '--detach', '--name', this.name, '--hostname', 'umbrel'],
      ...['--cap-add=ALL', ...dropped.map((capability) => `--cap-drop=${capability}`)],
      ...['seccomp=unconfined', 'apparmor=unconfined', 'systempaths=unconfined'].map(
        (option) => `--security-opt=${option}`,
      ),
      ...['--security-opt=writable-cgroups=true', '--cgroupns=private'],
      ...['--device=/dev/fuse', '--device=/dev/net/tun', '--tmpfs=/run', '--tmpfs=/tmp:exec'],
      ...['--stop-signal=SIGRTMIN+3', `--volume=${this.name}:/data`, ...ports],
      ...[this.image, '/sbin/init'],
    ]);
    const port = (inside) =>
      run('docker', ['port', this.name, String(inside)])
        .trim()
        .split(':')
        .at(-1);
    await until(
      () =>
        fetch(`http://127.0.0.1:${port(80)}/`).then(
          (res) => res.ok,
          () => false,
        ),
      'Starting umbrelOS',
      90,
    );
    // umbrelOS replaces this folder when it gets the store, which would remove our package again
    await until(
      () => this.exec('sh', '-c', `test -d ${STORE} && echo yes || true`).trim() === 'yes',
      'Getting the app store',
      90,
    );
    this.client('user.register.mutate', '--name', 'tester', '--password', this.password);
    // The browser has to use the real address, because the app and the passkeys are bound to it
    this.hostRules = [443, 2000, 4646]
      .map((inside) => `MAP umbrel.local:${inside} 127.0.0.1:${port(inside)}`)
      .join(', ');
  }

  stop() {
    run('docker', ['rm', '--force', this.name]);
    run('docker', ['volume', 'rm', this.name]);
  }

  /** Puts the package in the app store on the Umbrel, like a refresh of the store does. */
  offer(dir) {
    const target = `${STORE}/${APP}`;
    this.exec('rm', '-rf', target);
    this.exec('mkdir', target);
    // Not with `docker cp`, which does not see the folders that umbrelOS mounts
    const files = run('tar', ['-c', '-C', dir, '.'], {
      encoding: 'buffer',
      env: { ...process.env, COPYFILE_DISABLE: '1' }, // no extra files from macOS
    });
    run('docker', ['exec', '--interactive', this.name, 'tar', '-x', '-C', target], {
      input: files,
    });
    this.exec('find', target, '-name', '.gitkeep', '-delete');
    this.exec('chown', '-R', 'umbrel:umbrel', target);
  }

  async lifecycle(action, version) {
    try {
      this.client(`apps.${action}.mutate`, '--appId', APP);
    } catch (error) {
      throw new Error(`Umbrel could not ${action} the app:\n${this.logs().slice(-3000)}`, {
        cause: error,
      });
    }
    await until(
      () => /state["']?: ["']ready/.test(this.client('apps.state.query', '--appId', APP)),
      `The ${action} of the app`,
      180,
    );
    for (const app of APPS) {
      const running = this.exec(
        ...['docker', 'inspect', '--format={{.Config.Image}}', `${APP}_${app}_1`],
      );
      if (!running.includes(`:${version}@`)) {
        throw new Error(`After the ${action}, ${app} runs ${running.trim()} and not ${version}`);
      }
    }
  }

  logs() {
    return this.exec('sh', '-c', `docker logs ${APP}_server_1 2>&1 || true`);
  }

  /** Crashes that a restart policy would hide, and errors in the log of the server. */
  checkHealth() {
    for (const service of [...APPS, 'db', 'redis']) {
      const format = '--format={{.State.Running}} {{.RestartCount}}';
      const state = this.exec('docker', 'inspect', format, `${APP}_${service}_1`).trim();
      if (state !== 'true 0')
        throw new Error(`${service} is not stable (running, restarts: ${state})`);
    }
    const errors = this.logs()
      .split('\n')
      .filter((line) => /\b(ERROR|FATAL)\b/.test(line));
    if (errors.length) throw new Error(`Errors in the server log:\n${errors.join('\n')}`);
  }
}

/** What a user does in the browser, and a Nostr app over the relays. */
class Session {
  /** What the browser refused to load or run. */
  blocked = new Set();

  static async open(umbrel) {
    const require = createRequire(join(ROOT, 'apps', 'web', 'package.json'));
    const session = new Session();
    session.umbrel = umbrel;
    session.nostr = {
      ...require('nostr-tools/pure'),
      ...require('nostr-tools/nip19'),
      ...require('nostr-tools/nip46'),
    };
    session.browser = await require('@playwright/test').chromium.launch({
      args: ['--ignore-certificate-errors', `--host-resolver-rules=${umbrel.hostRules}`],
    });
    session.page = await session.newPage();
    // A passkey needs a device; this is a virtual one
    session.cdp = await session.page.context().newCDPSession(session.page);
    await session.cdp.send('WebAuthn.enable');
    await session.cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    return session;
  }

  /** A browser that is signed in to Umbrel, but not to Bunker46. */
  async newPage() {
    const context = await this.browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    // Umbrel's proxy is between the browser and our Content Security Policy
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) this.blocked.add(message.text());
    });
    await page.goto(ORIGIN);
    await page.getByRole('textbox', { name: 'Password' }).fill(this.umbrel.password);
    await page.getByRole('button', { name: `Open Bunker46` }).click();
    await page.waitForURL((url) => url.origin === ORIGIN);
    return page;
  }

  async setUp() {
    const { page, nostr } = this;
    this.password = `${randomBytes(12).toString('hex')}A1!`;
    await page.goto(`${ORIGIN}/register`);
    await page.getByPlaceholder('Choose a username').fill('tester');
    await page.getByPlaceholder('At least 8 characters').fill(this.password);
    await page.getByPlaceholder('Repeat password').fill(this.password);
    await page.getByRole('button', { name: 'Create Account' }).click();
    await page.waitForURL(/\/dashboard/);

    const secretKey = nostr.generateSecretKey();
    this.publicKey = nostr.getPublicKey(secretKey);
    await page.goto(`${ORIGIN}/keys`);
    await page.getByRole('button', { name: 'Import Key' }).first().click();
    const form = page.getByRole('heading', { name: 'Import Nsec Key' }).locator('..');
    await form.getByPlaceholder('nsec1... or hex private key').fill(nostr.nsecEncode(secretKey));
    await form.getByRole('button', { name: 'Import Key' }).click();
    await this.expectKey(page);

    await page.goto(`${ORIGIN}/connections`);
    await page.getByRole('button', { name: 'Generate bunker:// URI' }).first().click();
    await page.getByRole('combobox').first().selectOption({ index: 1 });
    const response = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().includes('/api/bunker'),
    );
    await page.getByRole('button', { name: 'Generate URI', exact: true }).click();
    const [uri] = JSON.stringify(await (await response).json()).match(/bunker:\/\/[^"\\]+/);
    this.bunker = await nostr.parseBunkerInput(uri);
    this.clientKey = nostr.generateSecretKey();
    await this.sign({ connect: true });

    await page.goto(`${ORIGIN}/settings/security`);
    await page.getByRole('button', { name: 'Register Passkey' }).click();
    const registered = page.getByText('Passkey registered successfully!');
    // Versions before 0.3.0 do not ask for the password
    const dialog = page.getByRole('alertdialog');
    await dialog.or(registered).first().waitFor();
    if (await dialog.isVisible()) {
      await dialog.getByLabel('Current Password').fill(this.password);
      await dialog.getByRole('button', { name: 'Continue' }).click();
    }
    await registered.waitFor();
  }

  async expectKey(page) {
    const start = this.nostr.npubEncode(this.publicKey).slice(0, 20);
    await page.getByText(start).first().waitFor();
  }

  /** Signs as the paired app. Only the first time connects, so later ones prove that it is kept. */
  async sign({ connect = false } = {}) {
    const signer = this.nostr.BunkerSigner.fromBunker(this.clientKey, this.bunker, {});
    try {
      if (connect) await within(signer.connect(), 'Pairing over the relays', 30_000);
      const event = await within(
        signer.signEvent({
          kind: 1,
          content: 'Test of the Umbrel package, not published',
          tags: [],
          created_at: Math.floor(Date.now() / 1000),
        }),
        'Signing over the relays',
        30_000,
      );
      if (event.pubkey !== this.publicKey || !this.nostr.verifyEvent(event)) {
        throw new Error('The signature is not valid');
      }
    } finally {
      await signer.close();
    }
  }

  /** Everything from setUp has to be there, and has to work without setting it up again. */
  async expectKept() {
    // Leave the app first: an open page can still renew its session after the cookie is gone
    await this.page.goto('about:blank');
    await this.page.context().clearCookies({ name: /refresh/i });
    await this.page.goto(`${ORIGIN}/login`);
    await this.page.getByRole('button', { name: 'Sign in with Passkey' }).click();
    await this.page.waitForURL(/\/dashboard/);
    await this.page.goto(`${ORIGIN}/keys`);
    await this.expectKey(this.page);
    await this.sign();

    const page = await this.newPage();
    await page.goto(`${ORIGIN}/login`);
    await page.getByPlaceholder('Enter username').fill('tester');
    await page.getByPlaceholder('Enter password').fill(this.password);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(/\/dashboard/);
    const status = await page.evaluate(async () => {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'second', password: 'TestPassword1!' }),
      });
      return response.status;
    });
    if (status !== 403) throw new Error(`Registering a second account gives ${status}, not 403`);
    await page.context().close();
  }
}

function latestUmbrelOS() {
  return run('gh', ['api', 'repos/getumbrel/umbrel/releases/latest', '--jq', '.tag_name']).trim();
}

export async function testOnUmbrel({ from, to, umbrelos = latestUmbrelOS(), keep = false }) {
  const steps = [];
  const done = (step) => {
    steps.push(step);
    console.log(`  OK  ${step}`);
  };
  const umbrel = new Umbrel(umbrelos);
  const version = packageVersion(to);
  const first = packageVersion(from ?? to);
  console.log(`- testing on umbrelOS ${umbrelos} (the first time, this downloads about 6 GB)`);
  run('docker', ['pull', '--quiet', umbrel.image]);
  let session;
  try {
    await umbrel.start();
    const architecture = umbrel.exec('dpkg', '--print-architecture').trim();

    umbrel.offer(from ?? to);
    await umbrel.lifecycle('install', first);
    session = await Session.open(umbrel);
    await session.setUp();
    done(
      `Installed ${first}, opened it at ${ORIGIN}, created an account, imported a throwaway key, ` +
        'paired a client, signed an event and registered a passkey (with a virtual authenticator).',
    );

    const kept =
      'The account, key, connection and passkey were still there, and signing worked without pairing again.';
    if (from) {
      umbrel.offer(to);
      await umbrel.lifecycle('update', version);
      await session.expectKept();
      done(`Updated to ${version}. ${kept}`);
    }
    await umbrel.lifecycle('restart', version);
    await session.expectKept();
    done(`Restarted the app. ${kept}`);
    umbrel.checkHealth();
    if (session.blocked.size) {
      throw new Error(`The browser blocked content:\n${[...session.blocked].join('\n')}`);
    }
    done('No container restarted by itself, and the server logged no errors.');
    return { umbrelos, architecture, steps };
  } catch (error) {
    for (const page of session?.browser.contexts().flatMap((context) => context.pages()) ?? []) {
      const text = await page
        .locator('body')
        .innerText()
        .catch(() => '');
      console.error(`  The browser was at ${page.url()}:\n${text.slice(0, 500)}`);
    }
    throw error;
  } finally {
    await session?.browser.close();
    if (keep) console.log(`- kept the container and volume ${umbrel.name}`);
    else umbrel.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      'from-version': { type: 'string' },
      umbrelos: { type: 'string' },
      keep: { type: 'boolean' },
    },
  });
  const older = mkdtempSync(join(tmpdir(), 'bunker46-umbrel-'));
  try {
    const version = values['from-version'];
    if (version) {
      cpSync(PACKAGE, older, { recursive: true });
      const digests = Object.fromEntries(APPS.map((app) => [app, findDigest(app, version)]));
      const missing = APPS.filter((app) => !digests[app]);
      if (missing.length) throw new Error(`No ${version} image for: ${missing.join(', ')}`);
      setVersion(older, version, digests);
    }
    await testOnUmbrel({
      from: version && older,
      to: PACKAGE,
      umbrelos: values.umbrelos,
      keep: values.keep,
    });
  } catch (error) {
    console.error(`\nFAILED: ${error.message}${error.stderr ? `\n${error.stderr}` : ''}`);
    process.exitCode = 1;
  } finally {
    rmSync(older, { recursive: true, force: true });
  }
}
