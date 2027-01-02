// Reads and changes the files of the Umbrel package, and looks up the published images.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..', '..');
export const PACKAGE = join(ROOT, 'packaging', 'umbrel', 'bunker46');
export const WORK = join(ROOT, 'packaging', 'umbrel', '.work');
export const APPS = ['server', 'web'];

const image = (app) => `ghcr.io/bunker46/bunker46-${app}`;

export function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
}

/** Replaces exactly one match, so that a changed file layout is an error and not a silent no-op. */
function replaceOne(text, pattern, replacement, what) {
  const count = [...text.matchAll(new RegExp(pattern, 'gm'))].length;
  if (count !== 1) throw new Error(`Expected one ${what}, found ${count}`);
  return text.replace(new RegExp(pattern, 'm'), () => replacement);
}

export function packageVersion(dir) {
  const match = readFileSync(join(dir, 'umbrel-app.yml'), 'utf8').match(/^version: "(.+)"$/m);
  if (!match) throw new Error(`No version in ${dir}/umbrel-app.yml`);
  return match[1];
}

/** Sets the version, both images and, when given, the release notes. */
export function setVersion(dir, version, digests, notes) {
  const composeFile = join(dir, 'docker-compose.yml');
  let compose = readFileSync(composeFile, 'utf8');
  for (const app of APPS) {
    compose = replaceOne(
      compose,
      `${image(app)}:\\S+`,
      `${image(app)}:${version}@${digests[app]}`,
      `${app} image`,
    );
  }
  const manifestFile = join(dir, 'umbrel-app.yml');
  let manifest = readFileSync(manifestFile, 'utf8');
  manifest = replaceOne(manifest, '^version: .*$', `version: "${version}"`, 'version');
  if (notes !== undefined) {
    manifest = replaceOne(
      manifest,
      '^releaseNotes:.*\\n(?:[ \\t]+.*\\n|\\n)*',
      `${releaseNotesField(notes)}\n\n`,
      'releaseNotes',
    );
  }
  writeFileSync(composeFile, compose);
  writeFileSync(manifestFile, manifest);
}

/** Folded YAML joins single line breaks, so a new paragraph needs two blank lines. */
function releaseNotesField(notes) {
  const paragraphs = notes
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => `  ${paragraph.trim().replace(/\s*\n\s*/g, ' ')}`);
  return paragraphs[0].trim()
    ? `releaseNotes: >-\n${paragraphs.join('\n\n\n')}`
    : 'releaseNotes: ""';
}

/** The summary at the top of a version in the changelog, above the first list of changes. */
export function changelogSummary(version) {
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const start = changelog.indexOf(`\n## [${version}]`);
  if (start === -1) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const body = changelog.slice(changelog.indexOf('\n', start + 1) + 1);
  const summary = body.slice(0, body.search(/^##/m)).trim();
  if (!summary) throw new Error(`The ${version} section has no summary; pass --notes <file>`);
  return summary;
}

function inspect(reference) {
  return JSON.parse(run('docker', ['buildx', 'imagetools', 'inspect', '--raw', reference]));
}

/** The digest of the multi-arch index, or null while the image is not published. */
export function findDigest(app, version) {
  const reference = `${image(app)}:${version}`;
  try {
    const format = '{{json .Manifest}}';
    return JSON.parse(
      run('docker', ['buildx', 'imagetools', 'inspect', reference, '--format', format]),
    ).digest;
  } catch (error) {
    if (/not found/i.test(error.stderr ?? '')) return null;
    throw new Error(`Could not look up ${reference}: ${error.stderr || error.message}`, {
      cause: error,
    });
  }
}

/** The check from the README: each platform must be built by CI from the tag of this version. */
export function verifyImage(app, version, digest) {
  const { manifests } = inspect(`${image(app)}@${digest}`);
  for (const architecture of ['amd64', 'arm64']) {
    const platform = manifests.find(
      ({ platform: p }) => p?.os === 'linux' && p.architecture === architecture,
    );
    if (!platform) throw new Error(`${image(app)}:${version} has no linux/${architecture}`);
    const provenance = manifests.find(
      (m) => m.annotations?.['vnd.docker.reference.digest'] === platform.digest,
    );
    if (!provenance) throw new Error(`${image(app)}:${version} has no provenance`);
    const reference = `${image(app)}@${provenance.digest}`;
    run('cosign', [
      'verify',
      '--certificate-oidc-issuer=https://token.actions.githubusercontent.com',
      '--certificate-identity-regexp=^https://github.com/docker/github-builder/.github/workflows/build.yml@',
      '--certificate-github-workflow-repository=bunker46/bunker46',
      `--certificate-github-workflow-ref=refs/tags/v${version}`,
      reference,
    ]);
    if (inspect(reference).subject?.digest !== platform.digest) {
      throw new Error(`The provenance of ${image(app)} linux/${architecture} is for another image`);
    }
  }
}
