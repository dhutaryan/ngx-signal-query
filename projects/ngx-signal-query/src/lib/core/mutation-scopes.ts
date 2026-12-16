import { type Observable, from, tap } from 'rxjs'

import { CancelledError } from './cancelled-error'
import type { MutationScope } from './mutation'
import { type Deferred, deferred } from './utils'

/**
 * A run's turn in the queue of its scope (see {@link MutationScopes}).
 *
 * @internal
 */
export type ScopeTurn = {
  /**
   * Emits once the runs ahead of this one are done, or fails with a
   * CancelledError if this one is cancelled first. `undefined` if there were
   * none ahead, so that it doesn't wait.
   */
  wait: Observable<void> | undefined
  /**
   * To be called once the run is done: takes it out of the queue, so that the
   * next one's turn comes.
   */
  end: () => void
}

// A run's place in a queue. Its promise wakes up a run that waits: either its
// turn has come, or it was cancelled.
type Place = Deferred<void> & { cancelled: boolean }

/**
 * The queues of the scopes that mutations name (see MutationOptions.scope):
 * the runs of one scope send their writes one after another.
 *
 * A run that waits is woken up through a promise, not through a call from the
 * run before it. So it goes on where its own mutate() was called from, inside
 * Angular's zone or outside it, and the runs of a long queue don't nest in
 * each other's call stack. Code that awaits the promise of the run before,
 * with no other async function in between, goes on first.
 *
 * @internal
 */
export class MutationScopes {
  // For the id of each scope, its runs that aren't done, in the order of
  // their mutate() calls. It's the first one's turn; the others wait.
  readonly #queues = new Map<string, Set<Place>>()

  /** Puts a run at the end of its scope's queue, if it has a scope. */
  join(scope: MutationScope | undefined): ScopeTurn {
    if (!scope) return { wait: undefined, end: () => undefined }

    const queue = this.#queues.get(scope.id) ?? new Set()
    const waits = queue.size > 0
    const place = { ...deferred(), cancelled: false }

    this.#queues.set(scope.id, queue.add(place))

    return {
      wait: waits ? untilTurn(place) : undefined,
      end: () => {
        queue.delete(place)

        // It's the turn of whichever run is first now. If the run that left
        // was still waiting, the first one's turn had come before: waking it
        // up again changes nothing.
        const [next] = queue

        if (next) next.resolve()
        else this.#queues.delete(scope.id)
      },
    }
  }

  /**
   * Cancels the runs that wait: their writes are never sent. Each keeps its
   * place until its hooks are done, as any run does. A run only looks at
   * `cancelled` as it wakes up, so this changes nothing for one that has gone
   * on to send its write.
   */
  cancelWaiting(): void {
    this.#queues.forEach((queue) =>
      queue.forEach((place) => {
        place.cancelled = true
        place.resolve()
      }),
    )
  }
}

// Waits until a run wakes up. That's a moment after its turn has come, or
// later, if its onMutate still runs, and it can be cancelled until then.
function untilTurn(place: Place): Observable<void> {
  return from(place.promise).pipe(
    tap(() => {
      if (!place.cancelled) return

      throw new CancelledError('The mutation was cancelled before it was sent')
    }),
  )
}
