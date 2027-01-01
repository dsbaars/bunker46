// Finds out which version and commit is being built. The web build imports it (vite.config.ts); the
// server build runs it to write dist/build-info.json: node scripts/build-info.mjs <output file>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');

function read(...path) {
  try {
    return readFileSync(join(...path), 'utf8').trim();
  } catch {
    return '';
  }
}

/** Reads the files of Git itself, because the Docker build has the .git directory but no git. */
function commitFromGit(root) {
  const git = join(root, '.git');
  const head = read(git, 'HEAD');
  if (!head.startsWith('ref: ')) return head;
  const ref = head.slice('ref: '.length);
  const packed = read(git, 'packed-refs')
    .split('\n')
    .find((line) => line.endsWith(` ${ref}`));
  return read(git, ref) || (packed?.split(' ')[0] ?? '');
}

/** GIT_COMMIT wins: CI builds from a checkout without a .git directory. */
export function buildInfo(root = ROOT, env = process.env) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const commit = [env.GIT_COMMIT ?? '', commitFromGit(root)].find((hash) =>
    /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(hash),
  );
  return { version, commit: commit ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = resolve(process.argv[2]);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(buildInfo())}\n`);
}
