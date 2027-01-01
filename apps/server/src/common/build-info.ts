import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BuildInfoDto } from '@bunker46/shared-types';

/** Written by scripts/build-info.mjs during the build. The server also starts without it. */
export function readBuildInfo(file = path.join(__dirname, '..', 'build-info.json')): BuildInfoDto {
  try {
    const { version, commit } = JSON.parse(readFileSync(file, 'utf8')) as BuildInfoDto;
    return { version, commit };
  } catch {
    return { version: null, commit: null };
  }
}

export const buildInfo = readBuildInfo();
