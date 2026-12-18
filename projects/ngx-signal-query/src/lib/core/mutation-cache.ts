import { EnvironmentInjector, Injectable, NgZone, inject } from '@angular/core'

import { Cache } from './cache'
import { injectHostApp } from './host-app'
import {
  type DefaultedMutationOptions,
  type MutationFilters,
  type MutationKey,
  type MutationSnapshot,
  Mutation,
} from './mutation'
import { injectMutationCacheCallbacks } from './mutation-cache-callbacks'
import { MutationScopes } from './mutation-scopes'
import { lazyPendingTasks } from './pending-tasks'
import { hashKey, partialMatchKey } from './utils'

/**
 * A change to the mutations, as {@link QueryClient.mutationEvents} reports
 * it. Each event holds the run as a {@link MutationSnapshot}, taken at the
 * change, and its `type` tells what happened:
 * - `added`: a run was made, by a call of `mutate()` or `mutateAsync()`;
 * - `removed`: a run was dropped, and `reason` says why: `'gc'` once it was
 *   done and no component showed it any more, or `'clear'` for the client's
 *   `clear()`;
 * - `updated`: the run's state changed, and `action.type` says how:
 *   `'pending'` the run started, its `onMutate` gave the context, or its
 *   turn in its scope came;
 *   `'failed'` an attempt failed, and another follows or the run fails;
 *   `'success'` or `'error'` the run is done, its hooks included;
 * - `observerAdded` and `observerRemoved`: a component started or stopped
 *   showing the run.
 */
export type MutationCacheNotifyEvent =
  | { readonly type: 'added'; readonly mutation: MutationSnapshot }
  | {
      readonly type: 'removed'
      readonly mutation: MutationSnapshot
      readonly reason: 'gc' | 'clear'
    }
  | {
      readonly type: 'updated'
      readonly mutation: MutationSnapshot
      readonly action: {
        readonly type: 'pending' | 'failed' | 'success' | 'error'
      }
    }
  | { readonly type: 'observerAdded'; readonly mutation: MutationSnapshot }
  | { readonly type: 'observerRemoved'; readonly mutation: MutationSnapshot }

/** @internal */
@Injectable()
export class MutationCache extends Cache<
  Mutation<unknown, unknown, unknown, unknown>,
  MutationCacheNotifyEvent
> {
  #lastId = 0
  // The queues of the runs that have a scope. A run leaves its queue once
  // it's done, whether the cache holds it longer, for a component that shows
  // it, or forgot it before that, on clear().
  readonly #scopes = new MutationScopes()
  // What each mutation it builds needs from the app, having no injector of
  // its own (see MutationConfig). The pending tasks are looked up for each
  // task (see lazyPendingTasks).
  readonly #pendingTasks = lazyPendingTasks(inject(EnvironmentInjector))
  readonly #zone = inject(NgZone)
  readonly #callbacks = injectMutationCacheCallbacks()
  readonly #reportError = injectHostApp().reportError

  build<TData, TError, TVariables, TContext>(
    options: DefaultedMutationOptions<TData, TError, TVariables, TContext>,
  ): Mutation<TData, TError, TVariables, TContext> {
    const mutation = new Mutation({
      mutationId: ++this.#lastId,
      options,
      cache: this,
      scopes: this.#scopes,
      pendingTasks: this.#pendingTasks,
      zone: this.#zone,
      reportError: this.#reportError,
      callbacks: this.#callbacks,
    })

    this.addEntry(
      String(mutation.mutationId),
      mutation as Mutation<unknown, unknown, unknown, unknown>,
    )
    this.emit({ type: 'added', mutation: mutation.snapshot() })

    return mutation
  }

  /**
   * Forgets every run. One in flight goes on (see Mutation#execute); one that
   * waits for its turn in its scope is cancelled, since its write isn't sent
   * yet.
   */
  override clear(): void {
    super.clear()
    this.#scopes.cancelWaiting()
  }

  findAll(
    filters: MutationFilters = {},
  ): Array<Mutation<unknown, unknown, unknown, unknown>> {
    const { status } = filters

    // Reads the reactive `entries()` so findAll() works inside computed().
    // The key is checked before the state, so a computed tracks the state of
    // only the runs whose key matches: a run's key never changes, so no other
    // run can come to match.
    return this.entries().filter(
      (mutation) =>
        matchesKey(mutation.mutationKey, filters) &&
        (!status || mutation.state().status === status),
    )
  }

  /**
   * Drops the run from the cache. Returns whether it was there: clear() may
   * have dropped it already.
   */
  remove<TData, TError, TVariables, TContext>(
    mutation: Mutation<TData, TError, TVariables, TContext>,
  ): boolean {
    return this.removeEntry(String(mutation.mutationId))
  }
}

// Whether a run's key matches the filters, the way a query's key does: it
// starts with the filters' key or, with `exact`, equals it. A run without a
// key matches only filters without one.
function matchesKey(
  key: MutationKey | undefined,
  { mutationKey, exact }: MutationFilters,
): boolean {
  if (!mutationKey) return true
  if (!key) return false

  return exact
    ? hashKey(key) === hashKey(mutationKey)
    : partialMatchKey(key, mutationKey)
}
