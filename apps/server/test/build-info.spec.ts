import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readBuildInfo } from '../src/common/build-info.js';
import { buildInfo } from '../../../scripts/build-info.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

let root: string;
const write = (file: string, text: string) => {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'build-info-'));
  write('package.json', '{"version":"1.2.3"}');
});
afterEach(() => rmSync(root, { recursive: true }));

describe('scripts/build-info.mjs', () => {
  it('reads the commit of the branch', () => {
    write('.git/HEAD', 'ref: refs/heads/feat/x\n');
    write('.git/refs/heads/feat/x', `${A}\n`);
    write('.git/packed-refs', `# pack-refs with: peeled\n${B} refs/heads/feat/x\n`);
    expect(buildInfo(root, {})).toEqual({ version: '1.2.3', commit: A });
  });

  it('reads the commit of a packed branch', () => {
    write('.git/HEAD', 'ref: refs/heads/main\n');
    write('.git/packed-refs', `${A} refs/remotes/origin/main\n${B} refs/heads/main\n`);
    expect(buildInfo(root, {}).commit).toBe(B);
  });

  it('reads the commit of a checked out tag', () => {
    write('.git/HEAD', `${A}\n`);
    expect(buildInfo(root, {}).commit).toBe(A);
  });

  it('prefers GIT_COMMIT', () => {
    write('.git/HEAD', `${A}\n`);
    expect(buildInfo(root, { GIT_COMMIT: B }).commit).toBe(B);
  });

  it.each([{}, { GIT_COMMIT: '' }, { GIT_COMMIT: 'main' }])(
    'does not know the commit without Git and with %j',
    (env) => {
      expect(buildInfo(root, env)).toEqual({ version: '1.2.3', commit: null });
    },
  );
});

describe('readBuildInfo', () => {
  it('reads what the build wrote', () => {
    write('build-info.json', JSON.stringify({ version: '1.2.3', commit: A }));
    expect(readBuildInfo(path.join(root, 'build-info.json'))).toEqual({
      version: '1.2.3',
      commit: A,
    });
  });

  it('knows nothing without the file', () => {
    expect(readBuildInfo(path.join(root, 'build-info.json'))).toEqual({
      version: null,
      commit: null,
    });
  });
});
