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
import type { QueryFilters, QueryKey } from './types'

/** @internal */
@Injectable()
export class QueryCache extends Cache<Query<unknown, unknown>> {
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
  getOrCreate<TData, TError = Error, TQueryFnData = TData>(
    key: QueryKey,
    gcTime: number,
    queryHash = hashKey(key),
  ): Query<TData, TError, TQueryFnData> {
    const exist = this.getEntry(queryHash)

    if (exist) return exist as Query<TData, TError, TQueryFnData>

    return this.addEntry(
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
    ) as Query<TData, TError, TQueryFnData>
  }

  get<TData, TError = Error, TQueryFnData = TData>(
    key: QueryKey,
  ): Query<TData, TError, TQueryFnData> | undefined {
    return this.getEntry(hashKey(key)) as
      | Query<TData, TError, TQueryFnData>
      | undefined
  }

  /**
   * Like get(), but reactive, as findAll() is: a computed or an effect that
   * calls it re-runs when an entry is added or removed.
   */
  find<TData, TError = Error, TQueryFnData = TData>(
    key: QueryKey,
  ): Query<TData, TError, TQueryFnData> | undefined {
    this.entries()

    return this.get<TData, TError, TQueryFnData>(key)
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
  remove<TData, TError, TQueryFnData = TData>(
    query: Query<TData, TError, TQueryFnData>,
  ): void {
    // Guard on identity, not just the hash: a stale instance (already removed
    // and recreated under the same key) must not evict the current query.
    if (this.getEntry(query.queryHash) === query) {
      // Whoever removes it, gc or removeQueries, it leaves cleaned up: its
      // fetch cancelled and its gc timer cleared.
      query.destroy()
      this.removeEntry(query.queryHash)
    }
  }

  override clear(): void {
    this.getAll().forEach((query) => query.destroy())
    super.clear()
  }
}
