import {
  DestroyRef,
  EnvironmentInjector,
  Injectable,
  NgZone,
  inject,
} from '@angular/core'

import { Cache } from './cache'
import { lazyPendingTasks } from './pending-tasks'
import { injectQueryCacheCallbacks } from './query-cache-callbacks'
import { hashKey, partialMatchKey } from './utils'
import { Query } from './query'
import type {
  DefaultError,
  QueryFilters,
  QueryKey,
  QuerySnapshot,
} from './types'

/**
 * A change to the queries in the cache, as {@link QueryClient.queryEvents}
 * reports it. Each event holds the query as a {@link QuerySnapshot}, taken
 * at the change, and its `type` tells what happened:
 * - `added`: the cache got a new query, for a key it didn't hold, such as
 *   one that a component starts to show, or that `query()` or
 *   `setQueryData()` brings;
 * - `removed`: the cache dropped a query, and `reason` says why: `'gc'`
 *   once nothing had used it for its `gcTime`, or `'removeQueries'` or
 *   `'clear'` for the call of the client that dropped it;
 * - `updated`: the query's state changed, and `action.type` says how:
 *   `'fetch'` a fetch started; `'failed'` an attempt of it failed, and
 *   another follows unless the fetch fails for good or stops; `'success'`
 *   the query got data, from a fetch or without one, such as from
 *   `setQueryData()` or `initialData`; `'error'` the fetch failed for good;
 *   `'invalidate'` the query was marked stale; `'cancel'` a fetch was
 *   stopped with nothing in its place, such as by `cancelQueries()`, and
 *   the query stays in the cache; `'reset'` `resetQueries()` put the query
 *   back to how a new one starts, and stopped its fetch, if one was in
 *   flight;
 * - `observerAdded` and `observerRemoved`: a component started or stopped
 *   showing the query.
 */
export type QueryCacheNotifyEvent =
  | { readonly type: 'added'; readonly query: QuerySnapshot }
  | {
      readonly type: 'removed'
      readonly query: QuerySnapshot
      readonly reason: 'gc' | 'removeQueries' | 'clear'
    }
  | {
      readonly type: 'updated'
      readonly query: QuerySnapshot
      readonly action: {
        readonly type:
          | 'fetch'
          | 'failed'
          | 'success'
          | 'error'
          | 'invalidate'
          | 'cancel'
          | 'reset'
      }
    }
  | { readonly type: 'observerAdded'; readonly query: QuerySnapshot }
  | { readonly type: 'observerRemoved'; readonly query: QuerySnapshot }

/** @internal */
@Injectable()
export class QueryCache extends Cache<
  Query<unknown, unknown>,
  QueryCacheNotifyEvent
> {
  // What each query it creates needs from the app, having no injector of its
  // own (see QueryConfig). The pending tasks are looked up for each task (see
  // lazyPendingTasks).
  readonly #pendingTasks = lazyPendingTasks(inject(EnvironmentInjector))
  readonly #zone = inject(NgZone)
  readonly #callbacks = injectQueryCacheCallbacks()

  constructor() {
    super()

    // The cache goes with the injector that provides it. Its queries stop
    // with it: once nothing can reach them, no fetch of theirs may keep the
    // app busy, and no timer of theirs may run on.
    inject(DestroyRef).onDestroy(() => this.clear())
  }

  // The hash is the key's, unless the caller brings the one the query had
  // elsewhere, as a query the server hands over does.
  getOrCreate<TData, TError = DefaultError, TQueryFnData = TData>(
    key: QueryKey,
    gcTime: number,
    queryHash = hashKey(key),
  ): Query<TData, TError, TQueryFnData> {
    const exist = this.getEntry(queryHash)

    if (exist) return exist as Query<TData, TError, TQueryFnData>

    const query = this.addEntry(
      queryHash,
      new Query({
        key,
        queryHash,
        cache: this,
        gcTime,
        pendingTasks: this.#pendingTasks,
        zone: this.#zone,
        callbacks: this.#callbacks,
      }),
    )

    this.emit({ type: 'added', query: query.snapshot() })

    return query as Query<TData, TError, TQueryFnData>
  }

  get<TData, TError = DefaultError, TQueryFnData = TData>(
    key: QueryKey,
  ): Query<TData, TError, TQueryFnData> | undefined {
    return this.getEntry(hashKey(key)) as
      | Query<TData, TError, TQueryFnData>
      | undefined
  }

  /**
   * Like get(), but reactive: a computed or an effect that calls it re-runs
   * when the key's query comes or goes (see findEntry()).
   */
  find<TData, TError = DefaultError, TQueryFnData = TData>(
    key: QueryKey,
  ): Query<TData, TError, TQueryFnData> | undefined {
    return this.findEntry(hashKey(key)) as
      | Query<TData, TError, TQueryFnData>
      | undefined
  }

  findAll<TData = unknown>(
    filters: QueryFilters = {},
  ): Array<Query<TData, unknown>> {
    const { queryKey, exact } = filters

    // Reads the reactive `entries()` so findAll() works inside computed().
    const all = this.entries() as Array<Query<TData, unknown>>

    if (!queryKey) return all

    if (exact) {
      const queryHash = hashKey(queryKey)

      return all.filter((query) => query.queryHash === queryHash)
    }

    return all.filter((query) => partialMatchKey(query.key, queryKey))
  }

  // Generic: a query is invariant in TError (its observers' retry options take
  // the error as an argument), so a typed one isn't a Query<unknown, unknown>.
  // Returns whether it dropped the query.
  remove<TData, TError, TQueryFnData = TData>(
    query: Query<TData, TError, TQueryFnData>,
  ): boolean {
    // Guard on identity, not just the hash: a stale instance (already removed
    // and recreated under the same key) must not evict the current query.
    if (this.getEntry(query.queryHash) !== query) return false

    // Whoever removes it, gc, removeQueries or clear, it leaves cleaned up:
    // its fetch cancelled and its gc timer cleared.
    query.destroy()

    return this.removeEntry(query.queryHash)
  }

  override clear(): void {
    this.getAll().forEach((query) => query.destroy())
    super.clear()
  }
}
