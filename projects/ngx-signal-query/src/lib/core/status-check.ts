import type { Signal } from '@angular/core'

import type { StatusCheck } from './types'

/**
 * Gives a signal the type of the status check that a result declares (see
 * StatusCheck). It's the same signal: the cast trusts it to be `true` exactly
 * while the result has that status.
 *
 * @internal
 */
export function statusCheck<TResult, TValues>(
  isInStatus: Signal<boolean>,
): StatusCheck<TResult, TValues> {
  return isInStatus as StatusCheck<TResult, TValues>
}
