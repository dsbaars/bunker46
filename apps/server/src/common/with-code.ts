import type { HttpException } from '@nestjs/common';
import type { ApiErrorCode } from '@bunker46/shared-types';

/**
 * Add a code to the response of an exception, so that the web interface can show the error in the
 * user's language. The status and the English message stay the same.
 *
 * The response must be an object. It is, unless `HttpException` itself was created with a string.
 */
export function withCode<T extends HttpException>(exception: T, code: ApiErrorCode): T {
  Object.assign(exception.getResponse(), { code });
  return exception;
}
