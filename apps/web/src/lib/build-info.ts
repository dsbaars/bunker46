import type { BuildInfoDto } from '@bunker46/shared-types';

declare const __BUILD_INFO__: BuildInfoDto;

/** Version and commit of this web interface. The server is built separately and can differ. */
export const webBuildInfo = __BUILD_INFO__;
