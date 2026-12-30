import { type Injector, PendingTasks } from '@angular/core'

import { isDestroyed } from './injector'

/**
 * The app's pending tasks, looked up through `injector` each time a task is
 * added rather than injected up front. In a test that sets
 * `rethrowApplicationErrors: false`, Angular creates the app's ErrorHandler
 * while it sets up change detection, which PendingTasks needs too. So if the
 * caches injected PendingTasks up front, an app whose ErrorHandler injects the
 * client couldn't start in such a test (NG0200).
 *
 * A fetch or a mutation run that starts once `injector`, or one above it, is
 * destroyed goes on without a task (see isDestroyed). Angular tears the app
 * down that way after each server render: it marks the app's injector
 * destroyed before it destroys the components, whose DestroyRef callbacks may
 * still start one.
 *
 * @internal
 */
export function lazyPendingTasks(
  injector: Injector,
): Pick<PendingTasks, 'add'> {
  return {
    add: () => {
      if (isDestroyed(injector)) return () => undefined

      return injector.get(PendingTasks).add()
    },
  }
}
