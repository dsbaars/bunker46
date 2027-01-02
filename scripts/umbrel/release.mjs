// Prepares the update of Bunker46 in the Umbrel App Store, and submits it when asked.
// See packaging/umbrel/README.md.
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import {
  APPS,
  PACKAGE,
  WORK,
  changelogSummary,
  findDigest,
  packageVersion,
  run,
  setVersion,
  verifyImage,
} from './package.mjs';
import { testOnUmbrel } from './test.mjs';

const UPSTREAM = 'getumbrel/umbrel-apps';
const APP = 'bunker46';
const FIRST_PR_BRANCH = 'add-bunker46';
const CLONE = join(WORK, 'umbrel-apps');
const RESULT = join(WORK, 'result.json');
const BODY = join(WORK, 'pr-body.md');
const USAGE = `Usage: node scripts/umbrel/release.mjs <version> [options]

Without options, this changes files on this computer only.

  --notes <file>   release notes for Umbrel users (default: the summary in CHANGELOG.md)
  --wait <min>     how long to wait for the images (default: 30)
  --use-ours       replace the package in the store by ours, instead of only the version and images
  --skip-test      do not test on umbrelOS; the pull request will say so
  --submit         submit the version that was prepared before: push it and open the pull request`;

const git = (...args) => run('git', ['-C', CLONE, ...args]).trim();
const ghJson = (...args) => JSON.parse(run('gh', args));
const log = (message) => console.log(`- ${message}`);

/** Identifies the content that was tested, so that nothing else can be submitted. */
function fingerprint() {
  git('add', '--all', APP);
  return createHash('sha256')
    .update(git('ls-files', '--stage', APP))
    .digest('hex');
}

async function publishedDigests(version, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const digests = Object.fromEntries(APPS.map((app) => [app, findDigest(app, version)]));
    const missing = APPS.filter((app) => !digests[app]);
    if (!missing.length) return digests;
    if (Date.now() > deadline) throw new Error(`No ${version} image for: ${missing.join(', ')}`);
    log(`waiting for the ${version} images of: ${missing.join(', ')}`);
    await new Promise((done) => setTimeout(done, 30_000));
  }
}

/** Until Umbrel accepts the app, a new version goes into the pull request that adds it. */
function openFirstPullRequest() {
  const owner = ghJson('api', 'user').login;
  const open = ghJson(
    ...['pr', 'list', '--repo', UPSTREAM, '--author', owner, '--head', FIRST_PR_BRANCH],
    ...['--state', 'open', '--json', 'url'],
  );
  return open[0]?.url;
}

/** Checks out a clean branch in the clone and returns where the update has to go. */
function checkOut(version) {
  const url = `https://github.com/${UPSTREAM}.git`;
  if (!existsSync(CLONE)) {
    mkdirSync(WORK, { recursive: true });
    run('git', ['clone', '--quiet', '--depth=1', url, CLONE]);
  }
  git('fetch', '--quiet', '--depth=1', url, 'master');
  const inStore = git('ls-tree', '--name-only', 'FETCH_HEAD', APP) === APP;
  const firstPr = inStore ? undefined : openFirstPullRequest();
  if (!inStore && !firstPr) {
    throw new Error(`${APP} is not in the store, and there is no open pull request to add it`);
  }
  const branch = inStore ? `update-${APP}-${version}` : FIRST_PR_BRANCH;
  if (firstPr) {
    const owner = ghJson('api', 'user').login;
    git('fetch', '--quiet', '--depth=1', `https://github.com/${owner}/umbrel-apps.git`, branch);
  }
  git('checkout', '--quiet', '--force', '-B', branch, 'FETCH_HEAD');
  git('clean', '--quiet', '-fd', APP);
  return { branch, firstPr };
}

// Umbrel adds the gallery, and the store keeps its own link and release notes
const STORE_FIELDS = ['gallery', 'submission', 'releaseNotes'];
const fieldPattern = (field) => new RegExp(`^${field}:.*\\n(?:[ \\t]+.*\\n|\\n)*`, 'm');

/** Replaces the package in the store by ours, except for the fields that belong to the store. */
function replaceStorePackage(dir) {
  const manifestFile = join(dir, 'umbrel-app.yml');
  const store = readFileSync(manifestFile, 'utf8');
  rmSync(dir, { recursive: true });
  cpSync(PACKAGE, dir, { recursive: true });
  let manifest = readFileSync(manifestFile, 'utf8');
  for (const field of STORE_FIELDS) {
    const value = store.match(fieldPattern(field))?.[0];
    if (value) manifest = manifest.replace(fieldPattern(field), () => value);
  }
  writeFileSync(manifestFile, manifest);
}

/** The content of each file, without the fields that belong to the store. */
function packageFiles(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name));
  return new Map(
    files.map((file) => {
      const name = relative(dir, file);
      let content = readFileSync(file, 'utf8');
      if (name === 'umbrel-app.yml') {
        for (const field of STORE_FIELDS) content = content.replace(fieldPattern(field), '');
      }
      // Umbrel only runs hooks that are executable
      const executable = Boolean(statSync(file).mode & 0o100);
      return [name, `${executable}\n${content}`];
    }),
  );
}

/** Umbrel may change the package in the store. Those changes must not be undone unnoticed. */
function compareWithOurs(dir) {
  const ours = packageFiles(PACKAGE);
  const store = packageFiles(dir);
  const differences = [...new Set([...ours.keys(), ...store.keys()])].filter(
    (name) => ours.get(name) !== store.get(name),
  );
  if (!differences.length) return;
  throw new Error(
    `The package here differs from the one in the store: ${differences.join(', ')}.\n` +
      `Compare ${PACKAGE}\n   with ${dir}\n` +
      'Take over what Umbrel changed. If the remaining differences are changes of ours that the ' +
      'store needs, run this again with --use-ours.',
  );
}

function pullRequestBody({ version, previous, test, useOurs }) {
  const tested = test
    ? `Umbrel testing performed, on umbrelOS ${test.umbrelos} through Umbrel's own app lifecycle:

${test.steps.map((step) => `- ${step}`).join('\n')}`
    : 'Umbrel testing performed: none. Only the linter was run.';
  const box = (checked) => (checked ? '[x]' : '[ ]');
  return `## Type

App update

## App

App ID: \`${APP}\`
Upstream project: https://github.com/bunker46/bunker46
Version: ${previous} to ${version}

- [x] I am a developer or maintainer of this app

## Summary

${changelogSummary(version)}

All changes: https://github.com/bunker46/bunker46/blob/v${version}/CHANGELOG.md

## Verification

${tested}

Environment tested:
- [ ] Umbrel device
- ${box(test)} Local umbrelOS test environment
- ${box(!test)} Not runtime tested

Architecture tested:
- ${box(test?.architecture === 'amd64')} amd64
- ${box(test?.architecture === 'arm64')} arm64

Known lint warnings or caveats: none.

## Notes

${useOurs ? 'The package changes in more places than the version and the images; see the diff.' : 'Only the version, the release notes and the two Bunker46 images change.'}
`;
}

async function prepare(version, options) {
  rmSync(RESULT, { force: true });
  const ours = packageVersion(PACKAGE);
  if (version.localeCompare(ours, 'en', { numeric: true }) < 0) {
    throw new Error(`The package already has ${ours}, which is newer than ${version}`);
  }
  const digests = await publishedDigests(version, Number(options.wait));
  for (const app of APPS) verifyImage(app, version, digests[app]);
  log('the images are published for amd64 and arm64, and signed by CI for this version');

  const notes = options.notes
    ? readFileSync(options.notes, 'utf8')
    : `${changelogSummary(version)}\n\nAll changes: https://github.com/bunker46/bunker46/blob/v${version}/CHANGELOG.md`;
  const { branch, firstPr } = checkOut(version);
  const store = join(CLONE, APP);
  const previous = packageVersion(store);
  const before = join(WORK, 'before');
  rmSync(before, { recursive: true, force: true });
  cpSync(store, before, { recursive: true });

  // Umbrel wants no release notes for an app that is new in the store
  setVersion(PACKAGE, version, digests, firstPr ? '' : notes);
  if (options['use-ours']) replaceStorePackage(store);
  setVersion(store, version, digests, firstPr ? '' : notes);
  compareWithOurs(store);
  log(`the package goes from ${previous} to ${version}`);

  run('npm', ['ci', '--ignore-scripts', '--silent'], { cwd: CLONE });
  const lint = run('npm', ['run', '--silent', 'lint:apps', '--', APP, '--check-images'], {
    cwd: CLONE,
  });
  if (!lint.includes('No issues found')) throw new Error(`Umbrel's linter reports:\n${lint}`);
  log("Umbrel's linter finds no issues");

  const test = options['skip-test']
    ? undefined
    : await testOnUmbrel({ from: previous === version ? undefined : before, to: store });
  const base = git('rev-parse', 'HEAD');
  const result = { version, previous, branch, base, firstPr, test, fingerprint: fingerprint() };
  writeFileSync(RESULT, JSON.stringify(result, null, 2));
  writeFileSync(BODY, pullRequestBody({ ...result, useOurs: options['use-ours'] }));

  console.log(`\n${git('diff', '--cached', '--', APP) || 'The store already has this version.'}`);
  console.log(`\nPull request text: ${BODY}`);
  console.log('Nothing is submitted yet. Check the changes above and the text, then run:');
  console.log(`  node scripts/umbrel/release.mjs ${version} --submit`);
  console.log('Also commit the changes in packaging/umbrel/bunker46 to this repository.');
}

function submit(version) {
  const result = existsSync(RESULT) ? JSON.parse(readFileSync(RESULT, 'utf8')) : {};
  if (result.version !== version) throw new Error(`First run this for ${version} without --submit`);
  const { branch, base, firstPr, previous } = result;
  if (git('branch', '--show-current') !== branch || fingerprint() !== result.fingerprint) {
    throw new Error('The package changed after it was checked. Run this again without --submit');
  }
  // Undoes the commit of an earlier attempt that could not be pushed
  git('reset', '--quiet', '--soft', base);
  if (!git('diff', '--cached', '--name-only')) throw new Error('There is nothing to submit');

  const owner = ghJson('api', 'user').login;
  const title = `Update Bunker46 to ${version}`;
  for (const key of ['user.name', 'user.email']) {
    git('config', key, run('git', ['-C', PACKAGE, 'config', key]).trim());
  }
  git('commit', '--quiet', '--message', title);
  run('gh', ['repo', 'fork', UPSTREAM, '--clone=false']);
  git(
    ...['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'],
    // Only this script writes to an update branch, so a second attempt may replace the first
    ...['push', '--quiet', ...(firstPr ? [] : ['--force'])],
    ...[`https://github.com/${owner}/umbrel-apps.git`, `HEAD:refs/heads/${branch}`],
  );
  if (firstPr) {
    rmSync(RESULT);
    console.log(`Pushed ${version} to ${firstPr}`);
    console.log(`Its text still describes ${previous}: update the version and the test results.`);
    return;
  }
  const url = run('gh', [
    ...['pr', 'create', '--repo', UPSTREAM, '--base', 'master', '--head', `${owner}:${branch}`],
    ...['--title', title, '--body-file', BODY],
  ]).trim();
  // Only now, so that --submit can be tried again when one of the steps above fails
  rmSync(RESULT);
  console.log(url);
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      notes: { type: 'string' },
      wait: { type: 'string', default: '30' },
      'use-ours': { type: 'boolean' },
      'skip-test': { type: 'boolean' },
      submit: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const version = positionals[0]?.replace(/^v/, '');
  if (!/^\d+$/.test(values.wait)) throw new Error('--wait needs a whole number of minutes');
  if (values.help || positionals.length !== 1 || !/^\d+\.\d+\.\d+$/.test(version)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
  } else if (values.submit) {
    submit(version);
  } else {
    await prepare(version, values);
  }
} catch (error) {
  console.error(`\nStopped: ${error.message}${error.stderr ? `\n${error.stderr}` : ''}`);
  process.exitCode = 1;
}
