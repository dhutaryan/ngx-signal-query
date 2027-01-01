import {
  type EffectCleanupRegisterFn,
  type EffectRef,
  type Injector,
  type Signal,
  ErrorHandler,
  NgZone,
  computed,
  effect,
  runInInjectionContext,
  signal,
  untracked,
} from '@angular/core'

import { pageVisibility } from './browser-events'
import { startPolling } from './polling'
import { QueryClient } from './query-client'
import {
  applyInitialData,
  type FetchArgs,
  type Query,
  type QuerySubscriber,
} from './query'
import { type ResultState, applySelect } from './select'
import { statusCheck } from './status-check'
import type {
  DefaultError,
  DefaultedQueryOptions,
  PlaceholderDataFunction,
  QueryBooleanOption,
  QueryFunction,
  QueryKey,
  QueryOptions,
  QueryResult,
  QuerySnapshot,
  QueryState,
} from './types'
import { hashKey, isValidTimeout } from './utils'

/**
 * The options an observer is created with: a query's options whose queryFn
 * gives TQueryFnData, which is the data itself for a plain query and one
 * page for an infinite query, and whose select, if there is one, gives
 * TSelected. The layer that creates the observer may add fields of its own,
 * like an infinite query's page options.
 *
 * @internal
 */
export type ObserverOptions<
  TData,
  TError,
  TQueryFnData,
  TSelected = TData,
> = Omit<QueryOptions<TData, TError, TSelected>, 'queryFn'> & {
  queryFn: QueryFunction<TQueryFnData>
}

/**
 * An observer's options with the client's defaults filled in.
 *
 * @internal
 */
export type DefaultedObserverOptions<TOptions, TData, TError, TQueryFnData> =
  TOptions & DefaultedQueryOptions<TData, TError, TQueryFnData>

/**
 * What a fetch made on behalf of an observer runs with: FetchArgs whose
 * retry policy and structuralSharing are always set, from the client's
 * defaults where the options leave them out.
 *
 * @internal
 */
export type ObserverFetchArgs<TData, TError, TQueryFnData> = FetchArgs<
  TData,
  TError,
  TQueryFnData
> &
  Pick<
    DefaultedQueryOptions<TData, TError, TQueryFnData>,
    'retry' | 'retryDelay' | 'structuralSharing'
  >

/**
 * Builds the fetch args from an observer's live options, for every fetch
 * made on its behalf: those it asks for and those the query makes for it.
 * injectQuery and injectQueries pass fetchArgsOf; an infinite query adds
 * its behavior, which fetches the pages.
 *
 * @internal
 */
export type FetchArgsBuilder<TOptions, TData, TError, TQueryFnData> = (
  options: DefaultedObserverOptions<TOptions, TData, TError, TQueryFnData>,
) => ObserverFetchArgs<TData, TError, TQueryFnData>

/**
 * One observed query: its reactive {@link QueryResult} and a `destroy()` that
 * ends the observation (unregisters from the query, stops polling). The data
 * of the result is what select gives, or the query's data without one. For a
 * layer built on the observer, such as an infinite query's: the state of the
 * observed query, its options, and `asObserver`, which runs `act` on its
 * behalf with the live options (see createQueryObserver).
 *
 * @internal
 */
export type QueryObserver<
  TData,
  TError = DefaultError,
  TQueryFnData = TData,
  TSelected = TData,
  TOptions = ObserverOptions<TData, TError, TQueryFnData, TSelected>,
> = {
  result: QueryResult<TData | TSelected, TError>
  destroy: () => void
  state: Signal<Readonly<QueryState<TData, TError>>>
  /**
   * The options that the effects go by, with the defaults filled in. Reading
   * it throws while optionsFn throws.
   */
  options: Signal<
    DefaultedObserverOptions<TOptions, TData, TError, TQueryFnData>
  >
  /**
   * Gives what `act` gives, or, while the observer is unlisted (see
   * createQueryObserver), undefined without running it.
   */
  asObserver: <R>(
    act: (on: {
      q: Query<TData, TError, TQueryFnData>
      options: DefaultedObserverOptions<TOptions, TData, TError, TQueryFnData>
      args: ObserverFetchArgs<TData, TError, TQueryFnData>
      by: QuerySubscriber<TData, TError, TQueryFnData>
    }) => R,
  ) => R | undefined
}

/**
 * Observes a single query and exposes its state as signals — the engine behind
 * {@link injectQuery} and {@link injectQueries}.
 *
 * Nothing is evaluated on creation: `optionsFn` is first called by the first
 * effect run or the first read of a result signal, so it may depend on state
 * that isn't ready while the owner is being constructed (inputs, fields
 * declared later).
 *
 * Effects are created on `injector` with `manualCleanup` so the observer can be
 * torn down on its own via `destroy()`, independently of the injector's
 * lifetime (a component may drop one query out of many). In a component
 * injector they run as view effects, elsewhere as root effects — the same as
 * `effect()` called directly in that context.
 *
 * Every fetch made on behalf of the observer runs with what `fetchArgs` builds
 * from the live options (see FetchArgsBuilder): what `liveOptionsFn` gives
 * right now, or, without it, what `optionsFn` gives. An owner whose
 * `optionsFn` may lag behind passes `liveOptionsFn`. injectQueries does: it
 * hands each query's observer its options from an effect, which runs only at
 * change detection.
 *
 * While `liveOptionsFn` gives null, the observer is unlisted: its owner asks
 * for no query with it, like injectQueries for a key that has left its list,
 * and nothing is fetched on its behalf.
 *
 * @internal
 */
export function createQueryObserver<
  TData,
  TError = DefaultError,
  TQueryFnData = TData,
  TSelected = TData,
  TOptions extends ObserverOptions<TData, TError, TQueryFnData, TSelected> =
    ObserverOptions<TData, TError, TQueryFnData, TSelected>,
>(
  optionsFn: () => TOptions,
  injector: Injector,
  fetchArgs: FetchArgsBuilder<TOptions, TData, TError, TQueryFnData>,
  liveOptionsFn?: () => TOptions | null,
): QueryObserver<TData, TError, TQueryFnData, TSelected, TOptions> {
  const client = injector.get(QueryClient)
  const cache = client.getQueryCache()

  // Every effect is registered here so destroy() covers all of them.
  const refs: EffectRef[] = []
  const track = (fn: (onCleanup: EffectCleanupRegisterFn) => void): void => {
    refs.push(effect(fn, { injector, manualCleanup: true }))
  }

  // Resolves config defaults (staleTime, gcTime) in one place instead of
  // scattering the logic across effects. The defaults don't depend on what
  // queryFn gives, so the client fills them in for any kind of query. Its
  // types know only a plain query, whose queryFn gives the data itself: the
  // options go in cast to a plain query's, and come back with their own type,
  // the defaults filled in.
  const withDefaults = (
    options: TOptions,
  ): DefaultedObserverOptions<TOptions, TData, TError, TQueryFnData> =>
    client.defaultQueryOptions(
      options as unknown as QueryOptions<TData, TError>,
    ) as unknown as DefaultedObserverOptions<
      TOptions,
      TData,
      TError,
      TQueryFnData
    >

  // Single source of truth for the options that the effects go by.
  const defaultedOptions = computed(() => withDefaults(optionsFn()))

  // The live options, with the defaults filled in, which every fetch goes
  // by: null while the observer is unlisted. Without liveOptionsFn, this is
  // defaultedOptions itself.
  const live: Signal<ReturnType<typeof defaultedOptions> | null> = liveOptionsFn
    ? computed(() => {
        const options = liveOptionsFn()

        return options === null ? null : withDefaults(options)
      })
    : defaultedOptions

  // The observer holds its query in several places, each for its own reader:
  // - switched: the query that the key or follow effect last moved it to;
  // - query: the observed query, which the result signals read: switched,
  //   or, before the key effect first runs, the current key's query,
  //   resolved on the spot;
  // - shown: the query the subscriber is registered with, which catches up
  //   with query when the subscriber effect runs;
  // - cached: the cache's entry for the key right now, undefined after
  //   removeQueries;
  // - since: the query that resolve() turned the observer to last, with what
  //   had landed in it last at that point, for isFetchedAfterMount.
  //   switchedSince holds `since` as it was at the last switch.

  // A query the observer turned to, and what had landed in it last by then
  // (see Query#lastLanding).
  type TurnedTo = {
    q: Query<TData, TError, TQueryFnData>
    landing: object | null
  }

  // The query the observer turned to last: isFetchedAfterMount tells from it
  // whether something has landed in the query since.
  const since = signal<TurnedTo | undefined>(undefined)

  // `since` as it was when the effects last switched the observer to a query
  // (see switchTo). The observer may turn to another query before the
  // effects move it there, as refetch() does for the next key. If the key
  // comes back before they do, they never left the query they switched to,
  // so the observer goes on from this rather than starting over.
  let switchedSince: TurnedTo | undefined

  // Resolves the query for a key, seeding one with no data yet with the
  // initialData of `options` (see applyInitialData). `options` are those
  // that the effects go by, unless a fetch made on the observer's behalf
  // passes the live ones that it fetches with, like asObserver and the poll
  // do. It writes signals (the cache's #version, the query's state, `since`),
  // so callers run it untracked: reached from a computed, a tracked write
  // throws NG0600.
  //
  // When it gives another query than last time (the first one, a new key's,
  // a key coming back, a new entry after removeQueries or clear()), the
  // observer turns to that query: `since` records it with what had landed in
  // it last, which isFetchedAfterMount goes by. For the query the effects
  // last switched to, `since` takes back what it was at the switch
  // (switchedSince). Each fetch that the observer asks for resolves its
  // query here first, so a response that comes back at once counts as
  // landing after that, however late the effects catch up.
  const resolve = (
    key: QueryKey,
    options: ReturnType<typeof defaultedOptions> = untracked(defaultedOptions),
  ): Query<TData, TError, TQueryFnData> => {
    const q = cache.getOrCreate<TData, TError, TQueryFnData>(
      key,
      options.gcTime,
    )

    applyInitialData(q, options)

    if (untracked(since)?.q !== q) {
      since.set(
        switchedSince?.q === q
          ? switchedSince
          : { q, landing: q.lastLanding() },
      )
    }

    return q
  }

  // The query the observer last switched to, by the key effect or the follow
  // effect below; unset until the key effect first runs.
  const switched = signal<Query<TData, TError, TQueryFnData> | undefined>(
    undefined,
  )

  // The observed query, resolved lazily: on the first read of a result signal
  // or the first effect run, whichever comes first. Resolving it calls
  // optionsFn, which may read inputs or fields that don't exist yet while the
  // owner is being constructed. A read before the key effect's first run
  // resolves the current key on the spot, so it already sees cached data and
  // initialData; from then on the key and follow effects switch queries.
  //
  // Such a read may put a new query in the cache in the middle of a
  // computation: say a parent's computed reads injectIsFetching(), then this
  // result for the first time. That computed doesn't hear of the new entry,
  // so the cache tells its readers again once the computation is over.
  const query = computed(
    () =>
      switched() ??
      untracked(() => {
        const key = defaultedOptions().queryKey
        const created = cache.get(key) === undefined
        const q = resolve(key)

        if (created) cache.notifyLater()

        return q
      }),
  )

  // The last query that had data when the observer left it, as it was then:
  // the placeholderData function gets it and its data. The observer leaves a
  // query on a switch: a key change, or the key coming back after a removal.
  // Taken synchronously before the switch, so it can't miss a just-resolved
  // value. Unlike TanStack's lastQueryWithDefinedData, it doesn't follow the
  // query afterwards: the function gets the data that was on screen. A reset of
  // the query on screen unsets it (see subscriber.onReset).
  const lastQuery = signal<QuerySnapshot<TData, TError> | undefined>(undefined)

  // Whether the options have a select, as the key effect last saw them; true
  // until it first runs. For error(), which without a select mustn't depend on
  // the options, so that they may read it (see applySelect).
  const hasSelect = signal(true)

  // Switches the observer to q, first keeping the query that it leaves for the
  // placeholderData function, if that query has data. q comes from resolve(),
  // which has just turned the observer to it, so `since` is q's.
  const switchTo = (q: Query<TData, TError, TQueryFnData>): void => {
    untracked(() => {
      const prev = switched()

      if (prev && prev !== q && prev.state().data !== undefined) {
        lastQuery.set(prev.snapshot())
      }
    })
    switched.set(q)
    switchedSince = untracked(since)
  }

  // Key effect: moves the observer to the query of the key that the options
  // give, and notes whether they have a select.
  track(() => {
    const { queryKey, select } = defaultedOptions()

    hasSelect.set(select !== undefined)
    switchTo(untracked(() => resolve(queryKey)))
  })

  // The query cached under the key right now, read reactively: undefined once
  // removeQueries drops it, and the new entry once something brings the key
  // back.
  const cached = computed(() =>
    cache.find<TData, TError, TQueryFnData>(defaultedOptions().queryKey),
  )

  // Follow effect: moves the observer to a new entry for its key. After
  // removeQueries the observer keeps the query the cache dropped and shows
  // what it had: the removal refetches nothing, which matches TanStack. On
  // the next run of optionsFn, the key effect resolves the key into a new
  // entry, and the fetch effect fetches it. Whatever brings the key back
  // before that, like a write, a refetch, a poll or another component, this
  // effect moves the observer there the way a key change does, and resolve()
  // seeds initialData into an entry still pending.
  track(() => {
    const entry = cached()

    if (!entry || entry === untracked(switched)) return

    switchTo(untracked(() => resolve(entry.key)))
  })

  // An untracked read of live that gives null instead of throwing, for the
  // library's own reads made from someone else's call, like an
  // invalidation's: null while the options throw, and while the observer is
  // unlisted. The owner's effects still report such an error to Angular, and
  // a read like this mustn't fail the caller or interrupt other queries.
  const liveOptions = (): ReturnType<typeof defaultedOptions> | null => {
    try {
      return untracked(live)
    } catch {
      return null
    }
  }

  // How this observer would refetch q by hand, like refetch() does, enabled
  // or not, and the initialData it has for q, from the live options; null
  // while there are none (see liveOptions), or once the key has moved on.
  // Before the key effect above catches up, queryFn and initialData are the
  // next query's already, so q mustn't be fetched or seeded with them.
  const refetchOptionsFor = (
    q: Query<TData, TError, TQueryFnData>,
  ): ReturnType<
    QuerySubscriber<TData, TError, TQueryFnData>['fetchOptions']
  > => {
    const options = liveOptions()

    if (!options || hashKey(options.queryKey) !== q.queryHash) return null

    return {
      ...fetchArgs(options),
      staleTime: options.staleTime,
      refetchOnWindowFocus: options.refetchOnWindowFocus,
      refetchOnReconnect: options.refetchOnReconnect,
      initialData: options.initialData,
      initialDataUpdatedAt: options.initialDataUpdatedAt,
    }
  }

  // q as the functions of `enabled`, `refetchInterval`, `refetchOnMount` and
  // `retryOnMount` get it (see QuerySnapshot). It reads q's state tracked,
  // unlike q.snapshot(), so a computed that asks follows the state; a caller
  // that mustn't depend on it asks untracked.
  const queryArg = (
    q: Query<TData, TError, TQueryFnData>,
  ): QuerySnapshot<TData, TError> => ({ ...q.snapshot(), state: q.state() })

  // Whether the `enabled` option lets this observer fetch q right now: only
  // `false` holds it back, whether it's the option itself or the answer of a
  // function, which goes by q as it is (see queryArg). Like TanStack,
  // anything else lets it fetch, even an answer that the types rule out, such
  // as an `undefined` from code without strict null checks.
  const enables = (
    option: QueryBooleanOption<TData, TError> | undefined,
    q: Query<TData, TError, TQueryFnData>,
  ): boolean => {
    const answer = typeof option === 'function' ? option(queryArg(q)) : option

    return answer !== false
  }

  // Whether the live options let this observer fetch q right now, asked
  // untracked for the library's own reads made from someone else's call,
  // like liveOptions(): false while there are none, and while a function in
  // `enabled` throws, which mustn't fail the caller or interrupt other
  // queries either.
  const liveEnables = (q: Query<TData, TError, TQueryFnData>): boolean => {
    const options = liveOptions()

    if (!options) return false

    try {
      return untracked(() => enables(options.enabled, q))
    } catch {
      return false
    }
  }

  // How this observer would fetch q right now, and when it wants q
  // refetched: refetchOptionsFor(q) while it is enabled, null while it is
  // disabled. Polling goes by it, and so does every fetch that the query
  // makes for this observer through the subscriber below:
  // - the refetch that invalidateQueries(), refetchQueries() or
  //   resetQueries() asks for;
  // - a refetch on window focus or on reconnect;
  // - the refetch an invalidation queues during a first load;
  // - the queryFn of each request after a fetch's first, a retry's included.
  // What the observer is asked for by hand, refetch(), fetchNextPage() and
  // fetchPreviousPage(), fetches whether it is enabled or not, and so do the
  // refetch that refetch() queues and the later requests of a fetch that the
  // observer asked for last (see Query#nextQueryFn).
  const fetchOptionsFor = (
    q: Query<TData, TError, TQueryFnData>,
  ): ReturnType<
    QuerySubscriber<TData, TError, TQueryFnData>['fetchOptions']
  > => (liveEnables(q) ? refetchOptionsFor(q) : null)

  // The query the subscriber below is registered with, set by the subscriber
  // effect: the subscriber answers for that one. query() is the next one as
  // soon as the key effect has run, before the subscriber moves there.
  let shown: Query<TData, TError, TQueryFnData> | undefined

  // Set once destroy() has run: the observer shows no query any more, so its
  // queryFn fetches none on the handle's behalf (see subscriber.fetches).
  let destroyed = false

  // The handle this observer registers with the query it shows
  // (Query#addObserver), moved from query to query along with the observer.
  // Each fetch the observer asks for passes it as `by`, so the query knows
  // who asks.
  const subscriber: QuerySubscriber<TData, TError, TQueryFnData> = {
    fetchOptions: () => (shown ? fetchOptionsFor(shown) : null),
    refetchOptions: () => (shown ? refetchOptionsFor(shown) : null),
    // Reads live itself, not through liveOptions(), which gives null both
    // while the options throw and while the observer is unlisted: asksFor
    // answers the two differently (see QuerySubscriber.asksFor).
    asksFor: (queryHash) => {
      try {
        const options = untracked(live)

        return options !== null && hashKey(options.queryKey) === queryHash
      } catch {
        return shown?.queryHash === queryHash
      }
    },
    fetches: (queryHash) => !destroyed && subscriber.asksFor(queryHash),
    structuralSharing: () => liveOptions()?.structuralSharing,
    onReset: () => {
      // Neither placeholderData nor select may bring the old data back.
      lastQuery.set(undefined)
      forgetSelection()
    },
  }

  // Runs `act` on behalf of this observer, on the query that the live options
  // ask for: `act` gets that query, the options, the fetch args built from
  // them, and the subscriber that tells the query who asks. The key, the
  // initialData that a new query is seeded with and the fetch args all come
  // from one read of the options, so a fetch can't go to another key's
  // query, nor seed its query from older options, whatever order the effects
  // run in. While the observer is unlisted, it runs nothing and gives
  // undefined. Untracked, like the client's methods: called from an effect,
  // it mustn't make the effect depend on the options or on the query.
  const asObserver: QueryObserver<
    TData,
    TError,
    TQueryFnData,
    TSelected,
    TOptions
  >['asObserver'] = (act) =>
    untracked(() => {
      const options = live()

      if (options === null) return undefined

      return act({
        q: resolve(options.queryKey, options),
        options,
        args: fetchArgs(options),
        by: subscriber,
      })
    })

  // Subscriber effect: registers the subscriber with the observed query,
  // query(), and moves it there on a switch. shown is the query it last
  // registered with.
  track((cleanup) => {
    const q = query()

    q.updateGcTime(untracked(defaultedOptions).gcTime)
    shown = q
    q.addObserver(subscriber)
    cleanup(() => q.removeObserver(subscriber))
  })

  // Whether this component's options let it fetch the observed query right
  // now: the answer that isEnabled() shows and that polling goes by. It
  // follows the query's state and the signals that a function reads, like
  // TanStack, which resolves enabled again on every update of the query.
  // Memoized, so changes that leave the answer alone don't wake the polling
  // effect.
  const enabled = computed(() => enables(defaultedOptions().enabled, query()))

  // The `enabled` option itself, which the fetch effect goes by: true or
  // false, or the function, a new one at each evaluation of the options when
  // it's written inline in them. Memoized, so options re-evaluations that
  // leave a boolean alone don't wake the effect.
  const enabledOption = computed(() => {
    const option = defaultedOptions().enabled

    return typeof option === 'function' ? option : option !== false
  })

  // Whether a component that starts showing q fetches it (TanStack's
  // shouldFetchOnMount): a query with data goes by refetchOnMount and
  // staleTime (see Query#shouldFetch), one that failed with no data by
  // retryOnMount, and any other query, such as a new one, loads. A function
  // of refetchOnMount or retryOnMount gets q (see queryArg).
  const fetchesOnStart = (
    q: Query<TData, TError, TQueryFnData>,
    {
      staleTime,
      refetchOnMount,
      retryOnMount,
    }: DefaultedQueryOptions<TData, TError, TQueryFnData>,
  ): boolean => {
    const state = q.state()

    if (state.data !== undefined) {
      const refetch =
        typeof refetchOnMount === 'function'
          ? refetchOnMount(queryArg(q))
          : refetchOnMount

      return q.shouldFetch(staleTime, refetch)
    }

    if (state.status !== 'error') return true

    const retry =
      typeof retryOnMount === 'function'
        ? retryOnMount(queryArg(q))
        : retryOnMount

    return retry !== false
  }

  // Whether the fetch effect below has seen a query yet. The first run that
  // does is the start, enabled or not: once the options turn `enabled` on,
  // shouldFetch decides, as on a key switch.
  let started = false

  // The observed query and the `enabled` option that the fetch effect last
  // ran with.
  let lastRun:
    | {
        q: Query<TData, TError, TQueryFnData>
        option: QueryBooleanOption<TData, TError>
      }
    | undefined

  // Fetch effect: fetches when the component starts showing the query, when
  // the observed query switches (key change) or when the options turn
  // `enabled` on, not on every re-evaluation of the options.
  // defaultQueryOptions() builds a fresh object each time, so tracking it
  // whole would refetch stale data whenever any signal read in optionsFn
  // changes, even one unrelated to the key. queryFn, staleTime and the retry
  // policy only parameterise the fetch and are read untracked (TanStack's
  // shouldFetchOptionally). The start goes by refetchOnMount and retryOnMount
  // (see fetchesOnStart), every later run by shouldFetch alone. Invalidation
  // isn't a trigger: invalidateQueries() refetches each active query once
  // itself. A query it skipped (see Query#refetchIfActive) stays invalidated,
  // so the next run here fetches it (shouldFetch sees isInvalidated), unless
  // that run is the start and fetchesOnStart says no, or staleTime says
  // 'static'. A fetch from before the invalidation that still runs is joined,
  // not replaced; isInvalidated outlives it, so the next trigger refetches.
  //
  // A reset is a trigger: resetQueries() fetches each active query itself too,
  // but skips one whose options throw or disable it then, such as options that
  // read another query reset with it. This effect fetches the skipped one, like
  // a new query, once its options let it (see Query#isReset). `enabled` alone
  // wouldn't tell when: the other query may have its data back before the
  // effect runs, and `enabled` then reads the same as at the last run.
  //
  // A function in `enabled` is asked at each run here, untracked, with the
  // query as it is now, so an answer that the query's state or a signal
  // turns to yes fetches nothing by itself. The options turn `enabled` on
  // when the option that this effect last ran with holds the query back as
  // it is now and theirs lets it fetch (TanStack's shouldFetchOptionally): a
  // function written inline is a new one at each evaluation of the options,
  // and one that says what the one before says fetches nothing.
  track(() => {
    const observed = query()
    const starting = !started

    started = true

    const reset = observed.isReset()
    const option = enabledOption()
    const previous = lastRun

    lastRun = { q: observed, option }

    if (!untracked(() => enables(option, observed))) return

    if (
      !reset &&
      previous?.q === observed &&
      untracked(() => enables(previous.option, observed))
    ) {
      return
    }

    // Tracked, so this effect runs again once the options change, as long as
    // no fetch has started since the reset: those of an injectQueries list may
    // still throw here, and another reset may come.
    if (reset) live()

    asObserver(({ q, options, args, by }) => {
      const fetches = starting
        ? fetchesOnStart(q, options)
        : q.shouldFetch(options.staleTime)

      if (fetches) q.fetch(args, { by })
    })
  })

  // The polling interval this observer asks for, or false for none. Memoized,
  // so the polling effect wakes only when the value changes. The function form
  // is resolved against the query (see queryArg), so it is re-resolved on
  // every update of its state, and a switch to false stops polling. 0 means
  // no polling, and so does a value no timer can hold: the timer would fire
  // over and over.
  const interval = computed(() => {
    const { refetchInterval } = defaultedOptions()
    const value =
      typeof refetchInterval === 'function'
        ? refetchInterval(queryArg(query()))
        : refetchInterval

    return isValidTimeout(value) && value > 0 ? value : false
  })

  // Whether the user can see the page right now; polls wait while they can't.
  const pageVisible = runInInjectionContext(injector, pageVisibility)
  // Angular's zone, which the polling timer stays out of.
  const zone = injector.get(NgZone)

  // Polling effect: refetches on an interval, independent of staleTime. The
  // timer restarts when the observed query switches, or when enabled or the
  // interval changes, like TanStack's setOptions does. It doesn't restart on
  // every re-evaluation of the options: defaultQueryOptions() builds a fresh
  // object each time, so tracking it whole would restart the timer whenever
  // any signal read in optionsFn changes. One that changes faster than the
  // interval would keep it from ever firing.
  //
  // Each poll comes ms after the query's last update, as in TanStack, whose
  // observer restarts its timer on every update of the query. So a fetch made
  // for any reason (another observer's poll, refetch(), an invalidation) or a
  // cache write pushes the next poll back. However many observers poll a key,
  // it's fetched once per interval. Unlike TanStack, the wait counts from
  // dataUpdatedAt, the last response or cache write, not from any change of
  // state: a fetch that starts or fails doesn't push it back.
  track((onCleanup) => {
    const q = query()

    if (!enabled()) return

    const ms = interval()

    if (!ms) return

    // Fetches the key with the live options as they are when it fires, which
    // may have changed since the effect ran. The key's entry is q, unless
    // removeQueries dropped it: then the poll puts the key back, as TanStack's
    // observer does before every fetch, and the follow effect moves this
    // observer there.
    //
    // While the page is hidden, the poll is skipped unless those options ask
    // to keep polling there, as in TanStack: nobody sees the data, and coming
    // back refetches it if it's stale. The timer keeps its schedule, so the
    // poll due next goes out once the page shows again.
    //
    // Resolving the key seeds initialData into a query that has no data yet,
    // so an initialData or initialDataUpdatedAt function that throws, throws
    // here. Then the poll fetches nothing, and the error goes to the
    // ErrorHandler that `injector` gives, outside Angular's zone, like the
    // poll itself. The timer keeps its schedule even if the handler throws
    // (see startPolling).
    const poll = (): void => {
      const options = fetchOptionsFor(q)
      const current = liveOptions()

      if (!options || !current) return

      if (current.refetchIntervalInBackground || pageVisible()) {
        try {
          resolve(q.key, current).fetch(options, { by: subscriber })
        } catch (error) {
          injector.get(ErrorHandler).handleError(error)
        }
      }
    }

    // The timer waits outside Angular's zone: with zone.js, a timer pending
    // there would keep the app from ever counting as stable. Each poll runs
    // outside it too, as a refetch asked for from outside the zone does: what
    // it changes still shows, since Angular renders a signal wherever it
    // changes. Only an app that turns that off with the deprecated
    // ignoreChangesOutsideZone doesn't see that a poll is in flight.
    onCleanup(
      zone.runOutsideAngular(() =>
        startPolling(ms, () => q.state().dataUpdatedAt, poll),
      ),
    )
  })

  // Placeholder layer: while the query is pending with no data, present
  // placeholderData as already-successful data. Purely presentational — the
  // cache entry stays 'pending' and the fetch proceeds, so isFetching keeps
  // reporting the real request and the placeholder is dropped on resolve.
  const resolved = computed<ResultState<TData, TError>>(() => {
    const state = query().state()
    const { placeholderData } = defaultedOptions()

    if (
      placeholderData !== undefined &&
      state.data === undefined &&
      state.status === 'pending'
    ) {
      const last = lastQuery()
      const data =
        typeof placeholderData === 'function'
          ? (placeholderData as PlaceholderDataFunction<TData, TError>)(
              last?.state.data,
              last,
            )
          : placeholderData

      if (data !== undefined) {
        return { data, status: 'success', isPlaceholderData: true }
      }
    }

    return { data: state.data, status: state.status, isPlaceholderData: false }
  })

  // Select layer: what the component's select makes of that. Like the
  // placeholder layer, it goes by defaultedOptions, not by live: the options
  // function of an injectQueries list may read the list's own results, and
  // reading live here would make that a cycle.
  const { resultState, resultError, forgetSelection } = applySelect(
    defaultedOptions,
    query,
    resolved,
    hasSelect,
  )

  const result: QueryResult<TData | TSelected, TError> = {
    data: computed(() => resultState().data),
    // Read from the query, unlike data(): a placeholder isn't the query's data
    // and has no time, so this stays 0 while one shows. The query stamps
    // dataUpdatedAt only along with data, so it's 0 while there's none.
    dataUpdatedAt: computed(() => query().state().dataUpdatedAt),
    status: computed(() => resultState().status),
    error: computed(() => resultError().error),
    errorUpdatedAt: computed(() => resultError().errorUpdatedAt),
    errorUpdateCount: computed(() => query().state().errorUpdateCount),
    isFetching: computed(() => query().state().fetchStatus === 'fetching'),
    fetchStatus: computed(() => query().state().fetchStatus),
    // A fetch in flight with no data to show: the first one, or a new attempt
    // after a failure. An active placeholder counts as data — the UI shows it,
    // not a loading state.
    isLoading: computed(
      () =>
        query().state().fetchStatus === 'fetching' &&
        resultState().status === 'pending',
    ),
    // A fetch in flight with data to show, a placeholder included: the
    // fetches that isLoading leaves out.
    isRefetching: computed(
      () =>
        query().state().fetchStatus === 'fetching' &&
        resultState().status !== 'pending',
    ),
    isPending: computed(() => resultState().status === 'pending'),
    isSuccess: statusCheck(computed(() => resultState().status === 'success')),
    isError: statusCheck(computed(() => resultState().status === 'error')),
    // A placeholder shows only while the query is 'pending', so in 'error'
    // resultState() holds the query's own data, or what select gave for it.
    isLoadingError: computed(
      () =>
        resultState().status === 'error' && resultState().data === undefined,
    ),
    isRefetchError: computed(
      () =>
        resultState().status === 'error' && resultState().data !== undefined,
    ),
    isPlaceholderData: computed(() => resultState().isPlaceholderData),
    // The same `enabled` that polling goes by. The fetch effect asks the
    // option at its own moments instead, so a function's answer may turn
    // true here with nothing fetched until the next of them.
    isEnabled: enabled,
    isFetched: computed(() => query().lastLanding() !== null),
    // query() first: a first read resolves the query, which sets `since`.
    // Until the effects catch up with a query the observer has turned to,
    // the observed query has nothing landed since.
    isFetchedAfterMount: computed(() => {
      const q = query()
      const turnedTo = since()
      const landing = q.lastLanding()

      return (
        turnedTo?.q === q && landing !== null && landing !== turnedTo.landing
      )
    }),
    failureCount: computed(() => query().state().fetchFailureCount),
    failureReason: computed(() => query().state().fetchFailureReason),
    // Force a fresh fetch regardless of staleTime and enabled (explicit user
    // intent — get current data): a fetch in flight is replaced, or, with no
    // data yet, let land first (see Query#refetch); with cancelRefetch:
    // false, it's joined instead (see Query#fetch). The promise settles as
    // whenFetched says. While the observer is unlisted, nothing is fetched
    // (see asObserver), and it resolves right away. While the options throw,
    // it throws their error, like mutate() does. Its `options` argument is
    // read with ?.: refetch passed to catch() gets the reason in its place,
    // which may be null.
    refetch: (options) =>
      whenFetched(
        asObserver(({ q, args, by }) =>
          options?.cancelRefetch === false
            ? q.fetch(args, { by })
            : q.refetch(args, { by, byHand: true }),
        ),
        result,
        options?.throwOnError,
      ),
  }

  return {
    result,
    destroy: () => {
      destroyed = true
      refs.forEach((ref) => ref.destroy())
    },
    state: computed(() => query().state()),
    options: defaultedOptions,
    asObserver,
  }
}

/**
 * The promise that a fetching call on a query's result returns, such as
 * refetch(): it settles once `fetched`, the fetch that the call waits for,
 * has settled, or at once when there's none. It resolves with the data and
 * the error that `result` shows then, and never rejects, unless
 * `throwOnError` is set: then it rejects when `fetched` does, with the same
 * error.
 *
 * @internal
 */
export function whenFetched<TData, TError>(
  fetched: Promise<unknown> | undefined,
  result: QueryResult<TData, TError>,
  throwOnError = false,
): Promise<{ data: TData | undefined; error: TError | null }> {
  const done = Promise.resolve(fetched)

  return (throwOnError ? done : done.catch(() => undefined)).then(() => ({
    data: result.data(),
    error: result.error(),
  }))
}
