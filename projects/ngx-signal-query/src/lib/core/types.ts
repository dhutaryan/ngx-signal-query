import type { Signal } from '@angular/core'
import type { Observable } from 'rxjs'

/**
 * Uniquely identifies a query and serves as its cache key. Use a serializable
 * array, from broad to specific, e.g. `['todos']` or `['todo', id]`.
 */
export type QueryKey = readonly unknown[]

// Only a type: no value is ever made for it, and a tagged key carries nothing
// at runtime. Not exported: an app's declaration files name DataTag<…>
// instead (see DataTag). A type built from a tagged key that TypeScript can't
// write as DataTag<…>, such as NonNullable<> of one, can't be written there
// either (TS4023); typing such a value QueryKey fixes that.
declare const dataTagSymbol: unique symbol

/**
 * A query key that also carries the type of the data cached under it. The
 * key of a {@link queryOptions} or {@link infiniteQueryOptions} definition
 * has this type. Only the type changes: at runtime the key is the array it
 * was written as.
 *
 * {@link QueryClient.getQueryData}, {@link QueryClient.getQueryState} and
 * {@link QueryClient.setQueryData} take the data type from such a key, with
 * no generic to write. A generic written out for it is checked: the data the
 * key carries has to fit it, so `<Todo[]>` for a todo's key is an error.
 *
 * @typeParam TQueryKey - Type of the key itself.
 * @typeParam TData - Type of the data cached under the key.
 */
// The tag is optional, so a key written out still fits where a tagged one is
// expected, as in a test's stub of a definition. A plain intersection, not a
// conditional type: an app's declaration files then name DataTag<…> for a
// definition it exports, rather than spelling out dataTagSymbol, which they
// can't import.
export type DataTag<TQueryKey extends QueryKey, TData> = TQueryKey & {
  readonly [dataTagSymbol]?: TData
}

/** What a query function is called with (see {@link QueryFunction}). */
export type QueryFunctionContext<TQueryKey extends QueryKey = QueryKey> = {
  /**
   * The key of the query being fetched, as the cache holds it. It has the
   * type of `queryKey`: written `['todo', id] as const`, each element keeps
   * its own type. A query a server render brought over (see
   * {@link withHydration}) holds its key as JSON brought it back: a `Date` in
   * it is a string there.
   */
  queryKey: TQueryKey
  /**
   * Aborted when the fetch is stopped before it's done: `cancelQueries()`,
   * `removeQueries()` or `clear()` stops it, a refetch replaces it, or no
   * component shows the query any more. All the attempts of a fetch get the
   * same signal, and it isn't aborted once the fetch lands or fails.
   *
   * Reading it says that the request is made with it, as
   * `fetch(url, { signal })` makes one: once no component shows the query,
   * such a `Promise` fetch is stopped as an `Observable` one is, rather than
   * left to run to the end.
   */
  signal: AbortSignal
}

/**
 * Fetches a query's data as an `Observable` or a `Promise`. It's called with
 * the query's key and an abort signal (see {@link QueryFunctionContext}); a
 * function that needs neither can take no parameters.
 */
export type QueryFunction<
  TData = unknown,
  TQueryKey extends QueryKey = QueryKey,
> = {
  // Declared as a method, whose parameter is checked both ways, unlike a
  // function's: a definition whose key has a narrower type, as
  // queryOptions() infers it (`string[]`, or a tuple with `as const`), still
  // fits where any key is expected, such as an entry of injectQueries.
  queryFn(
    context: QueryFunctionContext<TQueryKey>,
  ): Observable<TData> | Promise<TData>
}['queryFn']

/**
 * What the query function of an infinite query is called with: the query's
 * key and an abort signal, as for any query (see {@link QueryFunctionContext}),
 * and the param of the page to fetch.
 */
export type InfiniteQueryFunctionContext<
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
> = QueryFunctionContext<TQueryKey> & {
  /**
   * The param of the page to fetch: `initialPageParam` for the first page,
   * then what `getNextPageParam` or `getPreviousPageParam` gives (see
   * {@link InfinitePageOptions}).
   */
  pageParam: TPageParam
}

/**
 * Fetches one page of an infinite query as an `Observable` or a `Promise`.
 * It's called with the query's key, an abort signal and the page's param
 * (see {@link InfiniteQueryFunctionContext}); a function that needs none of
 * them can take no parameters.
 */
export type InfiniteQueryFunction<
  TPage = unknown,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
> = {
  // Declared as a method, as QueryFunction is: a definition whose key or
  // param has a narrower type still fits where any is expected.
  queryFn(
    context: InfiniteQueryFunctionContext<TQueryKey, TPageParam>,
  ): Observable<TPage> | Promise<TPage>
}['queryFn']

/**
 * The data of an infinite query: the pages fetched so far, in order, and the
 * param each one was fetched with, at the same index.
 */
export interface InfiniteData<TPage, TPageParam = unknown> {
  /** The pages, in the order they're shown. */
  pages: TPage[]
  /** The param each page was fetched with: `pageParams[i]` for `pages[i]`. */
  pageParams: TPageParam[]
}

/**
 * Gives the param of the page after the last one, from that page, all the
 * pages, the last page's param and all the params; `null` or `undefined`
 * when there is no next page.
 */
export type GetNextPageParamFunction<TPageParam, TPage = unknown> = (
  lastPage: TPage,
  allPages: TPage[],
  lastPageParam: TPageParam,
  allPageParams: TPageParam[],
) => TPageParam | null | undefined

/**
 * Gives the param of the page before the first one, from that page, all the
 * pages, the first page's param and all the params; `null` or `undefined`
 * when there is no previous page.
 */
export type GetPreviousPageParamFunction<TPageParam, TPage = unknown> = (
  firstPage: TPage,
  allPages: TPage[],
  firstPageParam: TPageParam,
  allPageParams: TPageParam[],
) => TPageParam | null | undefined

/**
 * How an infinite query pages: the param its first page is fetched with,
 * how the params of the pages around those it holds are found, and how many
 * pages it keeps.
 */
export interface InfinitePageOptions<TPage = unknown, TPageParam = unknown> {
  /**
   * The param the first page is fetched with while the query holds no
   * pages. Once it holds some, a refetch starts from the first page's own
   * param, whatever it is, `null` included.
   */
  initialPageParam: TPageParam
  /**
   * Gives the param of the next page, or `null` or `undefined` when there is
   * none. A refetch uses it too: it fetches each page after the first with
   * the param this gives for the page just fetched, as many pages as the
   * query held, and stops early when there is no next one.
   */
  getNextPageParam: GetNextPageParamFunction<TPageParam, TPage>
  /**
   * Gives the param of the page before the first one, or `null` or
   * `undefined` when there is none. Without it, there is no previous page.
   */
  getPreviousPageParam?: GetPreviousPageParamFunction<TPageParam, TPage>
  /**
   * How many pages the query keeps: a page added past it drops pages at the
   * other end, down to that many, and a refetch fetches the pages kept.
   * Lowered while the query holds more, it takes effect as the next page
   * comes, or with a refetch, which fetches the pages held and keeps the last
   * of them. Unset, or not above `0`, it keeps them all. Give
   * `getPreviousPageParam` along with it, or the pages dropped from the start
   * can't be fetched again.
   */
  maxPages?: number
}

/**
 * Lifecycle status of a query: no data yet (the first load, or a new attempt
 * after a failure), resolved, or failed.
 */
export type QueryStatus = 'pending' | 'success' | 'error'

/**
 * What a query's fetch is doing: `'fetching'` while one is in flight,
 * `'idle'` while none is. `'paused'` is part of the type, but never set: no
 * fetch waits for the network.
 */
export type FetchStatus = 'fetching' | 'paused' | 'idle'

/**
 * Which way a fetch adds a page to the pages that an infinite query holds:
 * `'forward'` adds the next one, `'backward'` the one before the first.
 */
export type FetchDirection = 'forward' | 'backward'

/**
 * What the latest fetch of a query was for, as
 * {@link QueryState.fetchMeta} holds it: `fetchMore` says which way it adds
 * a page to an infinite query.
 */
export type FetchMeta = {
  fetchMore?: { direction: FetchDirection }
}

/**
 * A query's state, as {@link QueryClient.getQueryState} gives it and a
 * {@link QuerySnapshot} holds it. Its fields have TanStack Query's names;
 * four older names stay, deprecated, until 2.0.
 */
export interface QueryState<TData = unknown, TError = DefaultError> {
  /** Last successfully resolved data, or `undefined` before the first success. */
  data: TData | undefined
  /**
   * When the data was last updated, as a timestamp in ms: when the last
   * response landed or `setQueryData` or `setQueriesData` wrote it; for
   * `initialData`, its `initialDataUpdatedAt`, or when it was seeded. `0`
   * while there is no data.
   */
  dataUpdatedAt: number
  /**
   * How many times data has landed in the query: a fetch's response or a
   * `setQueryData` or `setQueriesData` write. `initialData` doesn't count.
   */
  dataUpdateCount: number
  /** Current {@link QueryStatus}. */
  status: QueryStatus
  /**
   * The error the last fetch failed with, or `null`. A query with no data
   * clears it when it fetches again; one with data keeps it until the next
   * response, or a `setQueryData` or `setQueriesData` write, which leaves
   * `fetchFailureCount` and `fetchFailureReason` as they are.
   */
  error: TError | null
  /**
   * When a fetch of the query last failed, as a timestamp in ms: once the
   * fetch gave up, after its retries. `0` while none has. A fetch that
   * succeeds later leaves it as it is, and so does one that is cancelled.
   */
  errorUpdatedAt: number
  /**
   * How many fetches of the query have failed, each counted once, after its
   * retries. A fetch that succeeds or is cancelled leaves it as it is.
   */
  errorUpdateCount: number
  /**
   * `'fetching'` while a fetch is in flight, `'idle'` while none is (see
   * {@link FetchStatus}).
   */
  fetchStatus: FetchStatus
  /**
   * How many attempts of the latest fetch have failed so far, retries
   * included: back to `0` once it succeeds. A cancelled fetch puts back the
   * count from before it (see {@link QueryClient.cancelQueries}).
   */
  fetchFailureCount: number
  /**
   * The error of the latest fetch's last failed attempt: `null` while none
   * has failed, and once the fetch succeeds. A cancelled fetch puts back the
   * one from before it (see {@link QueryClient.cancelQueries}).
   */
  fetchFailureReason: TError | null
  /**
   * Which way the latest fetch went, for an infinite query:
   * `{ fetchMore: { direction: 'forward' } }` for the next page, with
   * `'backward'` as the direction for the previous one; `null` for a fetch
   * that adds no page, such as a first load or a refetch. It stays once the
   * fetch lands or fails; a cancelled fetch puts back the one from before it
   * (see {@link QueryClient.cancelQueries}).
   */
  fetchMeta: FetchMeta | null
  /**
   * Whether the query is marked stale: by `invalidateQueries`, or by a fetch
   * that failed, until the query is back in `'success'`. An invalidation's
   * mark is cleared by a fetch that gets all of the query's data again after
   * it, or by a `setQueryData` or `setQueriesData` write; a page that an
   * infinite query adds to pages read before the invalidation doesn't clear
   * it.
   */
  isInvalidated: boolean
  /**
   * @deprecated Use `dataUpdatedAt`, the same timestamp; this name goes in 2.0.
   */
  updatedAt: number
  /**
   * @deprecated Use `fetchStatus`, which is `'fetching'` while this is
   * `true`; this name goes in 2.0.
   */
  isFetching: boolean
  /**
   * @deprecated Use `fetchFailureCount`, the same count; this name goes in 2.0.
   */
  failureCount: number
  /**
   * @deprecated Use `fetchFailureReason`, the same error; this name goes in
   * 2.0.
   */
  failureReason: TError | null
}

/**
 * A query, as a cache callback (see {@link withQueryCache}), a cache event
 * (see {@link QueryClient.queryEvents}) and the functions of `enabled`,
 * `placeholderData`, `refetchInterval`, `refetchOnMount`,
 * `refetchOnWindowFocus`, `refetchOnReconnect`, `retryOnMount` and
 * `staleTime` get it: its key and the key's hash, its state, and the `meta`
 * of the options that its latest fetch ran with. A callback gets it as the
 * fetch left it, an event as the change left it, `placeholderData`'s function
 * the last query with data that the component left, as it was then (see
 * {@link PlaceholderDataFunction}), and any other such function as it is when
 * asked. What happens to the query afterwards doesn't change it.
 *
 * Left out, the data type is `unknown`, and the error type is
 * {@link DefaultError}, as for a query that names none. The callbacks and the
 * events get every query typed that way, whatever its own types are.
 */
export type QuerySnapshot<
  TData = unknown,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
> = {
  /** The query's key. */
  readonly queryKey: TQueryKey
  /** The key's hash, which the cache keeps the query under. */
  readonly queryHash: string
  /**
   * The query's state: for a callback, once the fetch ended, its outcome
   * included; for an event, right after the change; for `placeholderData`'s
   * function, when the component left the query; for any other option's
   * function, when it's asked.
   */
  readonly state: Readonly<QueryState<TData, TError>>
  /**
   * The `meta` of the options that the query's latest fetch ran with, if
   * they have one: for a callback, the fetch that ended. A query that hasn't
   * been fetched yet has none.
   */
  readonly meta: QueryMeta | undefined
}

/** Selects which queries an operation applies to (e.g. invalidate, cancel). */
export type QueryFilters = {
  /** Match queries whose key starts with (or, with `exact`, equals) this key. */
  queryKey?: QueryKey
  /** Require an exact key match instead of a prefix match. */
  exact?: boolean
}

/** Selects which queries `invalidateQueries` marks stale, and what it refetches. */
export type InvalidateQueryFilters = QueryFilters & {
  /**
   * Which of the marked queries to refetch now: `'active'`, the default,
   * refetches those a component shows; `'none'` refetches none, so each one
   * refetches when stale data next would, e.g. as a component starts showing
   * it. Queries nobody shows are only marked either way. A fetch of a query
   * not refetched now still lands, and the query stays marked: a component
   * that starts showing it meanwhile waits for that fetch.
   */
  refetchType?: 'active' | 'none'
}

/** A new value, or a function deriving it from the previous one. */
export type Updater<TInput, TOutput> = TOutput | ((input: TInput) => TOutput)

/**
 * `TOptions` without a `select`, for the signatures that a call without one
 * takes: the type of their result comes from the query function alone, so
 * declaring the result with another type is an error.
 *
 * No function has a `noSelect` field, so a `select` fits only the signatures
 * made for it. Otherwise one that adds a field to the data would fit here
 * too, and the field would be missing from the type of the result. The two
 * usual ways don't work:
 * - `Omit` doesn't turn a `select` away: an options function may return more
 *   fields than the type names.
 * - `select?: undefined` does, but it drops the function's type, which
 *   TypeScript still needs, as it types the callbacks by the first signature
 *   it tries. In `queryOptions`, a `select` made in place, such as
 *   `select: pluck('title')`, wouldn't compile.
 *
 * @internal
 */
export type WithoutSelect<TOptions> = TOptions & {
  select?: { noSelect: true }
}

/**
 * Computes placeholder data from the query that the component showed before:
 * the last one with data that it left, such as the previous page. It gets that
 * query's data, and the query as the component left it (see
 * {@link QuerySnapshot}), so it can keep the data only when it fits the new
 * key: the rows of the same filter, but not those of another one. Both are
 * `undefined` while there's no such query. Return `undefined` to show no
 * placeholder.
 */
export type PlaceholderDataFunction<
  TData = unknown,
  // any, so that a function typed with the data alone fits a query of any error
  // type and can pass the query it gets on to one that takes a QuerySnapshot.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TError = any,
  TQueryKey extends QueryKey = QueryKey,
> = {
  // Declared as a method: see QueryBooleanOption. placeholderData wraps its
  // types in NoInfer: neither form decides the query's data, error or key
  // type.
  option(
    previousData: TData | undefined,
    previousQuery?: QuerySnapshot<TData, TError, TQueryKey>,
  ): TData | undefined
}['option']

// T itself. TypeScript gives a type that it infers from inside a conditional
// type, in a function's parameter, a lower priority than one from queryFn or
// initialData, which replaces it. A declared result type ranks lower still:
// beside a function written for any data, a queryFn that takes its data type
// only from that declared type gets unknown. Not exported, so that the API docs
// don't list it as a type of its own.
type InferLast<T> = T extends unknown ? T : never

/**
 * How long a query's data stays fresh (see `staleTime`): a number of ms, or
 * `'static'` for data that nothing refetches on its own once the query has
 * it. A function gets the query (see {@link QuerySnapshot}) and gives one of
 * these.
 */
export type StaleTimeValue<
  TData = unknown,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
> =
  | number
  | 'static'
  // One function in two forms: see QueryBooleanOption.
  | {
      option(
        query: QuerySnapshot<NoInfer<TData>, TError, NoInfer<TQueryKey>>,
      ): number | 'static'
    }['option']
  | ((
      query: QuerySnapshot<
        InferLast<TData>,
        NoInfer<TError>,
        NoInfer<TQueryKey>
      >,
    ) => number | 'static')

/**
 * Polling interval in ms, `false` to disable, or a function that gets the
 * query (see {@link QuerySnapshot}) and returns the next interval (e.g. stop
 * polling on error).
 *
 * Each poll comes this many ms after the query's last update, a response or a
 * cache write, so a fetch made for any other reason pushes it back. `0` means
 * no polling, and so does a value no timer can hold: `Infinity`, a negative
 * number, or more than 2³¹−1 ms. The function runs again on every update of
 * the query, and the signals it reads are tracked.
 */
export type RefetchIntervalValue<
  TData = unknown,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
> =
  | number
  | false
  // One function in two forms: see QueryBooleanOption.
  | {
      option(
        query: QuerySnapshot<NoInfer<TData>, TError, NoInfer<TQueryKey>>,
      ): number | false | undefined
    }['option']
  | ((
      query: QuerySnapshot<
        InferLast<TData>,
        NoInfer<TError>,
        NoInfer<TQueryKey>
      >,
    ) => number | false | undefined)

/**
 * Whether a query refetches when a component starts showing it, the user
 * comes back to the page, or the network comes back (see `refetchOnMount`,
 * `refetchOnWindowFocus` and `refetchOnReconnect`): `true` refetches stale
 * data (see `staleTime`), `'always'` fresh data too, `false` never. A function
 * gets the query (see {@link QuerySnapshot}) and gives one of these.
 */
export type RefetchOnValue<
  TData = unknown,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
> =
  | boolean
  | 'always'
  // One function in two forms: see QueryBooleanOption.
  | {
      option(
        query: QuerySnapshot<NoInfer<TData>, TError, NoInfer<TQueryKey>>,
      ): boolean | 'always'
    }['option']
  | ((
      query: QuerySnapshot<
        InferLast<TData>,
        NoInfer<TError>,
        NoInfer<TQueryKey>
      >,
    ) => boolean | 'always')

/**
 * @deprecated Use {@link QueryBooleanOption}, the type of `retryOnMount`;
 * this name goes in 2.0.
 */
export type RetryOnMountValue<TData, TError> = QueryBooleanOption<TData, TError>

/**
 * An option that's on or off for a query, such as `enabled` or
 * `retryOnMount`: `true` or `false`, or a function that gets the query (see
 * {@link QuerySnapshot}) and gives one of these.
 */
export type QueryBooleanOption<
  TData = unknown,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
> =
  | boolean
  // One function in two forms: a function fits if it fits either one. The
  // method is checked both ways, like QueryFunction: a definition whose key has
  // a narrower type still fits where any key is expected, such as a helper's
  // parameter. Options given as an argument, such as to queryOptions(), are
  // checked before TypeScript types a queryFn that reads its context: with no
  // data type yet, and a key type narrower than the function's, a function
  // typed with the data fits the method neither way. The plain form gives that
  // check the function's data type (see InferLast), and queryFn's data type
  // replaces it later. NoInfer keeps the plain form's other types and the
  // method's data and key types out of inference: the key type comes from
  // queryKey, and a function written for any query doesn't widen the data type
  // that queryFn gives, or the key type.
  | {
      option(
        query: QuerySnapshot<NoInfer<TData>, TError, NoInfer<TQueryKey>>,
      ): boolean
    }['option']
  | ((
      query: QuerySnapshot<
        InferLast<TData>,
        NoInfer<TError>,
        NoInfer<TQueryKey>
      >,
    ) => boolean)

/**
 * Retry policy: `true`/`false` to enable/disable, a max retry count, or a
 * predicate `(failureCount, error) => boolean`.
 */
export type RetryValue<TError> =
  | boolean
  | number
  | ((failureCount: number, error: TError) => boolean)

/** Delay between retries: fixed ms, or a function of the attempt and error. */
export type RetryDelayValue<TError> =
  | number
  | ((failureCount: number, error: TError) => number)

/**
 * How new data merges with the data a query holds: `true` keeps every part
 * that didn't change, and the whole value when nothing did; `false` stores
 * the new data as is; a function merges them its own way.
 *
 * Only plain objects and arrays are compared, as JSON parsing makes them: any
 * other value, such as a `Date`, counts as changed. A function gets the data
 * the query holds (`undefined` before the first response) and the new data,
 * and returns what to store. It also runs for `setQueryData` writes, so it
 * should merge them rather than keep the old data.
 */
export type StructuralSharingValue<TData> =
  | boolean
  | ((oldData: TData | undefined, newData: TData) => TData)

/**
 * Types that an app declares once for the whole library, by declaration
 * merging. `defaultError` is the error type of every query and mutation that
 * names none (see {@link DefaultError}), `queryMeta` the type of every
 * query's `meta` (see {@link QueryMeta}), and `mutationMeta` that of every
 * mutation's (see {@link MutationMeta}). The file that declares them needs an
 * import or an export, such as the imports below: without one, its
 * declaration replaces the library's types rather than adding to them.
 *
 * ```ts
 * import type { HttpErrorResponse } from '@angular/common/http'
 * import type { QueryKey } from 'ngx-signal-query'
 *
 * declare module 'ngx-signal-query' {
 *   interface Register {
 *     defaultError: HttpErrorResponse
 *     queryMeta: { errorMessage?: string; silent?: boolean }
 *     mutationMeta: { invalidates?: QueryKey }
 *   }
 * }
 * ```
 */
// An interface, so that an app can add fields to it by declaration merging,
// which a type alias doesn't allow. Empty: an app adds the fields it needs.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Register {}

/**
 * The error type of a query or a mutation that names none: the
 * `defaultError` that the app declares on {@link Register}, or `Error`.
 * Nothing checks it at runtime: an error that the library makes itself, such
 * as a {@link CancelledError}, is an `Error` whatever the app declares.
 */
export type DefaultError = Register extends {
  defaultError: infer TError
}
  ? TError
  : Error

/**
 * The type of a query's `meta`: the `queryMeta` that the app declares on
 * {@link Register}, or any plain object.
 */
export type QueryMeta = Register extends {
  queryMeta: infer TMeta extends object
}
  ? TMeta
  : Record<string, unknown>

/**
 * The type of a mutation's `meta`: the `mutationMeta` that the app declares
 * on {@link Register}, or any plain object.
 */
export type MutationMeta = Register extends {
  mutationMeta: infer TMeta extends object
}
  ? TMeta
  : Record<string, unknown>

/** Configuration for a query, passed to {@link injectQuery} / {@link queryOptions}. */
export type QueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = {
  /** Unique cache key for this query. See {@link QueryKey}. */
  queryKey: TQueryKey
  /**
   * Fetcher returning the data as an `Observable` or `Promise`, given the
   * query's key and an abort signal (see {@link QueryFunctionContext}).
   * Return `null` for no data: `undefined` fails the fetch, with no retry.
   * Once no component shows the query, an `Observable` fetch in flight is
   * unsubscribed, which aborts an `HttpClient` request, and so is a `Promise`
   * one whose function read the signal, which is aborted; any other
   * `Promise` one runs to the end, and its response is kept. Either way,
   * Angular counts the app as busy until the fetch is done: a server render
   * and `whenStable()` wait for it. With zone.js, it runs outside Angular's
   * zone, as `HttpClient` sends its requests: what it starts, a timer say,
   * neither keeps the app busy nor runs change detection. Its data comes back
   * into the zone when the fetch was asked for from there.
   */
  queryFn: QueryFunction<TQueryFnData, TQueryKey>
  /**
   * Makes what `data()` shows, or what {@link QueryClient.query} resolves
   * with, out of the query's data, such as a part of it, a count, or the rows
   * that pass a filter. The cache keeps the query's data as it is.
   *
   * In a component it runs again when the data, the function or a signal that
   * the function reads changes. `data()` keeps the parts of what it gives that
   * didn't change, as the query does with its data, unless
   * `structuralSharing` is `false`. When it throws, that's an error of this
   * component alone: `error()` holds what it threw, and `data()` keeps the
   * value it showed for this query's data, if any.
   */
  select?: (data: InferLast<TQueryFnData>) => TData
  /**
   * How long fetched data stays fresh before refetching, in ms. Default `0`.
   * With `'static'`, nothing refetches the data that the query holds on its
   * own: not even `invalidateQueries()`, `refetchQueries()` or an option set
   * to `'always'`, and not after a refetch of it failed either. `refetch()`
   * and polling still fetch it. A function gets the query as it is each time
   * the data's freshness is checked, so the data can say how long it stays
   * fresh, such as an order that's closed and won't change. See
   * {@link StaleTimeValue}.
   */
  staleTime?: StaleTimeValue<TQueryFnData, TError, TQueryKey>
  /**
   * How long the query stays in the cache once nothing uses it (no component
   * shows it, no fetch of it is in flight), in ms. Default 5 minutes.
   * `Infinity` keeps it until it's removed, and so does anything over about
   * 24.8 days (2³¹−1 ms), the most a timer can hold. When components showing
   * it, `query()`, `infiniteQuery()` and `fetchQuery()` ask for different
   * gcTimes, the longest wins for as long as the query stays in the cache.
   * A longer gcTime restarts a running countdown, even on a fresh cache hit.
   * On the server it's always `Infinity`.
   */
  gcTime?: number
  /**
   * Retry policy on failure. Default `3`. On the server the default is `0`,
   * so the page shows a failure at once; a value set here or in
   * {@link withDefaultOptions} applies there too. See {@link RetryValue}.
   */
  retry?: RetryValue<TError>
  /** Delay between retries. See {@link RetryDelayValue}. */
  retryDelay?: RetryDelayValue<TError>
  /**
   * Refetch on a timer while the query is observed and enabled, whatever its
   * `staleTime`. While the page is hidden it doesn't poll, unless
   * `refetchIntervalInBackground` is set. The timer restarts only when the
   * key changes, the query turns enabled or disabled, or the interval
   * changes. On the server it doesn't poll: the page shows one fetch, and
   * polling starts once the browser takes over. See
   * {@link RefetchIntervalValue}.
   */
  refetchInterval?: RefetchIntervalValue<TQueryFnData, TError, TQueryKey>
  /**
   * Whether the query keeps polling while the page is hidden: the user is on
   * another tab, or the window is minimized. Default `false`: no poll goes out
   * while it's hidden; coming back refetches stale data (see
   * `refetchOnWindowFocus`), and polling goes on from there. Turn it on for
   * data that must stay current while the user is away, such as a count in
   * the tab's title.
   */
  refetchIntervalInBackground?: boolean
  /**
   * Whether the query refetches when the user comes back to the page, as the
   * tab or window turns visible again: `true` refetches stale data (see
   * `staleTime`), `'always'` fresh data too, `false` never. Default `true`.
   * However many components show the query, it refetches once. A function gets
   * the query as it is when the user comes back, so the query can skip the
   * refetch by its own state, such as a failure that stays until the user
   * retries. See {@link RefetchOnValue}.
   */
  refetchOnWindowFocus?: RefetchOnValue<TQueryFnData, TError, TQueryKey>
  /**
   * Whether the query refetches when the network comes back (the browser's
   * `online` event): `true` refetches stale data (see `staleTime`), so a
   * query that failed while offline loads again; `'always'` refetches fresh
   * data too, `false` never. Default `true`. A function gets the query as it is
   * when the network comes back. See {@link RefetchOnValue}.
   */
  refetchOnReconnect?: RefetchOnValue<TQueryFnData, TError, TQueryKey>
  /**
   * Whether a component that starts showing the query refetches the data it
   * holds: `true` refetches stale data (see `staleTime`), `'always'` fresh
   * data too, `false` never. Default `true`. It doesn't decide for a query
   * with no data: that one loads, unless its fetch failed (see
   * `retryOnMount`). Only the start counts: after a key switch, or once the
   * options turn `enabled` on, stale data is refetched whatever this says. A
   * function is asked when the component starts. See {@link RefetchOnValue}.
   */
  refetchOnMount?: RefetchOnValue<TQueryFnData, TError, TQueryKey>
  /**
   * Whether a component that starts showing the query fetches it again if it
   * failed with no data: `true` does, and shows the loading state, or
   * `placeholderData`, meanwhile; `false` leaves the error up until something
   * else fetches the query, such as `refetch()`, an invalidation or the user
   * coming back to the tab. Default `true`. A query with data goes by
   * `refetchOnMount` instead. A function is asked when the component starts.
   * See {@link QueryBooleanOption}.
   */
  retryOnMount?: QueryBooleanOption<TQueryFnData, TError, TQueryKey>
  /**
   * Seed data to render immediately (treated as already-resolved). It seeds a
   * query that has no data yet: a new one, or one whose fetch failed before it
   * had any. A function runs only then; returning `undefined` seeds nothing,
   * so the query loads as it would without it. {@link QueryClient.query} and
   * {@link QueryClient.infiniteQuery} seed it too, before `staleTime` decides
   * whether to fetch, so a fresh seed resolves with no request.
   */
  // undefined by name, for apps that set `exactOptionalPropertyTypes`.
  initialData?: TQueryFnData | (() => TQueryFnData | undefined) | undefined
  /**
   * Data shown while the query is `'pending'` with no data yet, either a value
   * or a function of the previous query and its data (see
   * {@link PlaceholderDataFunction} and {@link keepPreviousData}). Unlike
   * `initialData` it is never written to the cache: the query stays
   * `'pending'` underneath, and `isPlaceholderData` is `true` while shown. It
   * has the query's data type: a placeholder that doesn't fit is an error,
   * not a wider `data()`.
   */
  placeholderData?:
    | NoInfer<TQueryFnData>
    | PlaceholderDataFunction<
        NoInfer<TQueryFnData>,
        NoInfer<TError>,
        NoInfer<TQueryKey>
      >
  /**
   * Timestamp (ms) for `initialData`; older data is considered stale. A
   * function may give `undefined`: the seed then counts as fetched now, as
   * without this option.
   */
  initialDataUpdatedAt?: number | (() => number | undefined)
  /**
   * Whether new data keeps the parts of the cached data that didn't change,
   * so `data()` keeps its reference when a refetch brings the same data.
   * Default `true`; turn it off for large responses refetched often. A
   * function merges the query's data only: what `select` gives is compared as
   * with `true`. See {@link StructuralSharingValue}.
   */
  structuralSharing?: StructuralSharingValue<NoInfer<TQueryFnData>>
  /**
   * Whether the query fetches on its own: when a component starts showing
   * it, on a key switch, on an invalidation or `refetchQueries()`, on focus
   * or reconnect, and by polling. Default `true`. Options that turn it `true`
   * fetch stale data, and `refetch()` fetches whatever it says. A function
   * is asked at each of these and when the options change, with the query as
   * it is then, so the query can hold itself back by its own state, such as
   * a failure that stays until the user retries. Its answer turning `true`
   * fetches nothing by itself. See {@link QueryBooleanOption}.
   */
  enabled?: QueryBooleanOption<TQueryFnData, TError, TQueryKey>
  /**
   * What the app's cache callbacks need to know about the query, such as the
   * message to show when it fails (see {@link withQueryCache}). The library
   * itself doesn't read it. A callback gets the `meta` of the options that
   * the fetch ran with: those of the component the query is fetched for, or
   * of the call that fetches it, such as `query()`. Its type is the
   * `queryMeta` that the app declares on {@link Register}, if it does.
   */
  meta?: QueryMeta
}

/**
 * {@link QueryOptions} whose `initialData` always seeds the query: a value
 * whose type leaves `undefined` out, or a function whose return type does.
 * Such a query has data from its first read, so {@link injectQuery} gives a
 * {@link DefinedQueryResult} for it, and a {@link queryOptions} definition
 * keeps this type. Write it as the return type of a method that returns such
 * a definition, with a key type that carries the data type, such as
 * `DefinedInitialDataOptions<Todo[], DefaultError, Todo[], DataTag<QueryKey, Todo[]>>`:
 * with `QueryOptions` there, the seed drops out of the type, and `data()` may
 * be `undefined` again; with no {@link DataTag}, the key carries no data type.
 *
 * @typeParam TQueryFnData - Type of the data resolved by `queryFn`.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TData - Type of what `select` gives: the data of `queryFn`
 *   without one.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 */
export type DefinedInitialDataOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = QueryOptions<TQueryFnData, TError, TData, TQueryKey> & {
  // A seed that may be undefined, a value or what a function returns, doesn't
  // fit. Without Exclude it would: TQueryFnData would take undefined in from
  // the seed itself.
  initialData:
    | Exclude<TQueryFnData, undefined>
    | (() => Exclude<TQueryFnData, undefined>)
}

/**
 * {@link QueryOptions} with defaults resolved (internal, set by {@link QueryClient}).
 * `TQueryFnData` is what `queryFn` gives: the data itself, unless a fetch
 * makes the data out of several responses, such as the pages of a list.
 *
 * @deprecated What `defaultQueryOptions()` returns; this name goes in 2.0.
 * @internal
 */
export type DefaultedQueryOptions<
  TData,
  TError = DefaultError,
  TQueryFnData = TData,
> = Omit<QueryOptions<TData, TError>, 'queryFn' | 'select'> & {
  queryFn: QueryFunction<TQueryFnData>
  staleTime: StaleTimeValue<TData, TError>
  gcTime: number
  retry: RetryValue<TError>
  retryDelay: RetryDelayValue<TError>
  structuralSharing: StructuralSharingValue<TData>
  refetchOnWindowFocus: RefetchOnValue<TData, TError>
  refetchOnReconnect: RefetchOnValue<TData, TError>
  refetchOnMount: RefetchOnValue<TData, TError>
  retryOnMount: QueryBooleanOption<TData, TError>
  refetchIntervalInBackground: boolean
}

/**
 * Options of `refetch()` on a query's result (see {@link QueryResult}):
 * whether its promise rejects, and whether it replaces a fetch in flight.
 * An infinite query's `fetchNextPage()` and `fetchPreviousPage()` take
 * `throwOnError` too.
 */
export type RefetchOptions = {
  /**
   * Whether the call's promise rejects, like the client's `query()` does:
   * with the error of the fetch it waits for, when that fails, or with a
   * {@link CancelledError}, when that fetch stops with no data to give.
   * Default `false`: it resolves whatever happens. The query's state is the
   * same with either value. A failure nobody catches surfaces as an
   * unhandled rejection, like any async call's.
   */
  throwOnError?: boolean
  /**
   * Whether a fetch of the query already in flight is replaced. Default
   * `true`: it's cancelled and a fresh one starts, or, while the query has
   * no data yet, it lands first and a fresh one follows, unless a retry of
   * it already started after the call. With `false`, the call waits for that
   * fetch instead, whatever started it, and starts none. With no fetch in
   * flight, a fresh one starts either way.
   */
  cancelRefetch?: boolean
}

/**
 * A status check of a result, such as a query's `isSuccess()`: a signal of a
 * boolean that also narrows the result, in code and in templates. Where it's
 * `true`, the values that come with the status lose the `undefined` or `null`
 * that stands for no value: `todos.data()` inside `@if (todos.isSuccess())`.
 *
 * TypeScript doesn't know that the result is live: the narrower types stay for
 * the whole branch, though the status may change meanwhile.
 * - After an `await`, take what the awaited call gives, such as the data that
 *   `refetch()` resolves with. The same check asked again there leaves `never`
 *   in its `else`.
 * - A template reads a block's content after its check. A component created in
 *   between may have a failed query fetched again, and `error()` is `null` by
 *   then. `@if (todos.error(); as error)` reads it once.
 *
 * @typeParam TResult - The result that the check narrows.
 * @typeParam TValues - What the result's signals hold in that status, by name.
 */
// Its own signatures come before Signal's: TypeScript goes by the first one
// that takes the call, and Signal's narrows nothing.
//
// The first one narrows a result, a part of one, and an object that a result is
// spread into: what has signals and functions alone, or at least under all of
// the result's names. A class that keeps a check in a field has neither, as
// TypeScript never takes a class for a `Record<string, …>`. So the check is a
// plain signal there, and the other fields of the class keep their types, such
// as an `error: string | null`. The void is for a check that's called on its
// own.
//
// The second one is for a list of objects that hold the checks of different
// results beside other fields, such as the steps of a form. For a call on one
// of them, TypeScript merges the signatures of all those checks. Signal's own
// would be lost there: it names no `this`, so it goes into the narrowing ones.
export type StatusCheck<TResult, TValues> = {
  /**
   * Whether the result has this status. Where it does, the values that come
   * with the status have narrower types (see {@link StatusCheck}).
   */
  (
    this: Record<string, Callable> | Record<keyof TResult, Callable> | void,
  ): this is InStatus<TResult, TValues>
  /**
   * Whether the result has this status. Called on anything but a result, such
   * as a component that keeps the check in a field, it narrows nothing.
   */
  (this: unknown): boolean
} & Signal<boolean>

// What each field of a result is: a signal or a function.
type Callable = (...args: never) => unknown

/**
 * `TResult` while it has one status (see {@link StatusCheck}): the same result,
 * whose signals named in `TValues` hold those values.
 */
// One mapped type, not an intersection with the narrower signals: each of them
// would then be both signals, and calling it gives the first one's type.
export type InStatus<TResult, TValues> = {
  [K in keyof TResult]: K extends keyof TValues
    ? Signal<TValues[K]>
    : TResult[K]
}

/** Reactive result returned by {@link injectQuery}; every field is a signal. */
// It isn't a union by status, while InfiniteQueryResult is, both as in
// TanStack. An interface couldn't extend a union, nor could a function give the
// result back with a signal of its own.
export type QueryResult<TData = unknown, TError = DefaultError> = {
  /**
   * Last resolved data, or what `select` makes of it, or `undefined` before
   * the first success. It keeps its reference while refetches bring the same
   * data (see `structuralSharing`).
   */
  data: Signal<TData | undefined>
  /**
   * When the data was last updated, as a timestamp in ms: when the last
   * response landed or `setQueryData` or `setQueriesData` wrote it; for
   * `initialData`, its `initialDataUpdatedAt`, or when it was seeded; for data
   * a server render brought over (see {@link withHydration}), as it was on
   * the server. A refetch that brings the same data moves it too; one that
   * fails or is cancelled doesn't. `0` while there is no data, placeholder
   * data included.
   */
  dataUpdatedAt: Signal<number>
  /** Current {@link QueryStatus}. */
  status: Signal<QueryStatus>
  /**
   * The error the last fetch failed with, or `null`. It's cleared while a
   * query with no data is tried again, and kept while one with data
   * refetches. While `select` throws on the data, it's what `select` threw.
   */
  error: Signal<TError | null>
  /**
   * When a fetch of the query last failed, whoever made it, as a timestamp in
   * ms: once the fetch gave up, after its retries, not at each failed
   * attempt. `0` while none has. A fetch that succeeds later leaves it as it
   * is, and so does one that is cancelled. While `error()` is what `select`
   * threw, it's when `select` threw it.
   */
  errorUpdatedAt: Signal<number>
  /**
   * How many fetches of the query have failed, whoever made them, each once,
   * after its retries. A fetch that succeeds or is cancelled leaves it as it
   * is. `failureCount()` counts the failed attempts of the latest fetch
   * instead.
   */
  errorUpdateCount: Signal<number>
  /** Whether a fetch is in flight (including background refetches). */
  isFetching: Signal<boolean>
  /**
   * `isFetching()` as a status: `'fetching'` while a fetch is in flight,
   * `'idle'` while none is (see {@link FetchStatus}).
   */
  fetchStatus: Signal<FetchStatus>
  /**
   * Whether a fetch is in flight with no data to show: the first one, or a
   * new attempt after a failure (`isFetching && pending`).
   */
  isLoading: Signal<boolean>
  /**
   * Whether a fetch is in flight while there's data to show: a background
   * refetch (`isFetching && !pending`). Placeholder data counts as data, so a
   * load that shows `placeholderData` reads as a refetch. For an infinite
   * query, a fetch of the next or previous page doesn't count (see
   * `isFetchingNextPage()`).
   */
  isRefetching: Signal<boolean>
  /** Whether status is `'pending'` (no data resolved yet). */
  isPending: Signal<boolean>
  /**
   * Whether status is `'success'`. Narrows `data()` where it's `true` (see
   * {@link StatusCheck}).
   */
  isSuccess: StatusCheck<
    QueryResult<TData, TError>,
    { status: 'success'; data: TData }
  >
  /**
   * Whether status is `'error'`. Narrows `error()` where it's `true` (see
   * {@link StatusCheck}).
   */
  isError: StatusCheck<
    QueryResult<TData, TError>,
    { status: 'error'; error: TError }
  >
  /**
   * Whether the query failed with no data to show: `isError()` with `data()`
   * `undefined`, such as after a failed first load. While the query is tried
   * again it reads like a first load, `'pending'`, so this is `false` then.
   */
  isLoadingError: Signal<boolean>
  /**
   * Whether the query failed with data from before to show: `isError()` with
   * `data()` defined, such as after a failed refetch. Like `isError()`, it
   * stays `true` while the query is fetched again, until a fetch succeeds.
   * For an infinite query, it goes by the latest fetch, as
   * `isFetchNextPageError()` does: it's `false` while that fetch, in flight
   * or failed, is one of the next or previous page. What `select` threw
   * counts here even then, unless the page's fetch failed too.
   */
  isRefetchError: Signal<boolean>
  /** Whether `data` is placeholder data (see `placeholderData`), not cached data. */
  isPlaceholderData: Signal<boolean>
  /**
   * Whether this component's options leave the query enabled: its `enabled`
   * isn't `false`, nor a function that says no for the query as it is now.
   * A disabled query fetches nothing on its own, so with no data it stays
   * `'pending'` until a fetch made some other way lands: by `refetch()`, or
   * by another component that shows the key.
   */
  isEnabled: Signal<boolean>
  /**
   * Whether a fetch of the query has landed, with data or with an error, or
   * `setQueryData` or `setQueriesData` has written to it. Neither `initialData`
   * nor `placeholderData` counts. Data that a server render brought over (see
   * {@link withHydration}) counts if the server fetched the query, and not if
   * the query only held `initialData` there.
   */
  isFetched: Signal<boolean>
  /**
   * Whether a fetch of the query has landed, with data or with an error, or
   * `setQueryData` or `setQueriesData` has written to it, since the component
   * started showing the query, whoever made the fetch. A response that comes
   * back at once, such as `of()`'s, counts for the component that asked for it,
   * not for one that starts showing the query after it landed. A page that
   * shows cached data or `initialData` can wait for a fetch of its own with it.
   * A background refetch doesn't turn it back to `false`. A key change does,
   * until a fetch of the new key lands, and so does the key coming back after
   * `removeQueries()` or `clear()` dropped it, whatever brings it back. A
   * component that starts showing cached data fetches it as its
   * `refetchOnMount` says: by default only if it's stale for its `staleTime`,
   * always with `'always'`, never with `false`. When it fetches nothing, this
   * stays `false` until something else fetches the query.
   */
  isFetchedAfterMount: Signal<boolean>
  /**
   * How many attempts of the latest fetch have failed so far, retries
   * included: back to `0` once it succeeds.
   */
  failureCount: Signal<number>
  /**
   * The error of the latest fetch's last failed attempt: `null` while none
   * has failed, and once the fetch succeeds.
   */
  failureReason: Signal<TError | null>
  /**
   * Forces a fresh fetch. A fetch already in flight is cancelled, or, while
   * there's no data yet, let land and show first. Resolves once a fetch
   * started after the call has settled, or a fetch that replaced it has,
   * with `data` and `error` as the signals above hold them then. It never
   * rejects unless `throwOnError` is set: a failure shows in `error`. With
   * `cancelRefetch: false`, the call waits for a fetch already in flight
   * instead of starting a fresh one (see {@link RefetchOptions}).
   *
   * It settles sooner, with no fresh fetch:
   * - once the fetch let land is done, if it's cancelled or removed, or if
   *   by the time it lands this query has moved to another key or been
   *   destroyed and no enabled component shows the key;
   * - at once, for a result of {@link injectQueries} whose key has left the
   *   list.
   *
   * While `optionsFn` throws, it throws that error, like `mutate()` does.
   */
  refetch: (
    options?: RefetchOptions,
  ) => Promise<{ data: TData | undefined; error: TError | null }>
}

/**
 * The result {@link injectQuery} gives for a query whose `initialData` always
 * seeds it (see {@link DefinedInitialDataOptions}): the signals of a
 * {@link QueryResult}, with `data()` of the type `TData` rather than
 * `TData | undefined`. It fits wherever a `QueryResult` does.
 */
// Omit, not an intersection with QueryResult: data would then be both
// signals, and calling it gives the first one's type, TData | undefined.
// isError is here again, since a check narrows the result that it names.
// isSuccess has nothing to narrow here.
export type DefinedQueryResult<TData = unknown, TError = DefaultError> = Omit<
  QueryResult<TData, TError>,
  'data' | 'isError'
> & {
  /**
   * The query's data, or what `select` makes of it, from the first read on:
   * the data the query holds, or the seed whenever it holds none. It keeps its
   * reference while refetches bring the same data (see `structuralSharing`).
   * A `select` that throws before it has given a value leaves it `undefined`,
   * whatever the type says.
   */
  data: Signal<TData>
  /**
   * Whether status is `'error'`. Narrows `error()` where it's `true` (see
   * {@link StatusCheck}).
   */
  isError: StatusCheck<
    DefinedQueryResult<TData, TError>,
    { status: 'error'; error: TError }
  >
}

/**
 * Configuration for an infinite query, passed to {@link injectInfiniteQuery},
 * {@link infiniteQueryOptions} or {@link QueryClient.infiniteQuery}: those of
 * a query (see {@link QueryOptions}), whose data is the pages (see
 * {@link InfiniteData}), and how it pages (see {@link InfinitePageOptions}).
 */
export type InfiniteQueryOptions<
  TPage = unknown,
  TError = DefaultError,
  TData = InfiniteData<TPage>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
> = Omit<
  QueryOptions<InfiniteData<TPage, TPageParam>, TError, TData, TQueryKey>,
  'queryFn'
> &
  InfinitePageOptions<TPage, TPageParam> & {
    /**
     * Fetches one page as an `Observable` or `Promise`, given the query's
     * key, an abort signal and the page's param (see
     * {@link InfiniteQueryFunctionContext}). Return `null` for a page with no
     * data: `undefined` fails the fetch, with no retry. Otherwise it behaves
     * as a query's `queryFn` does, page by page (see {@link QueryOptions}).
     */
    queryFn: InfiniteQueryFunction<TPage, TQueryKey, TPageParam>
  }

/**
 * {@link DefinedInitialDataOptions} for an infinite query:
 * {@link InfiniteQueryOptions} whose `initialData` always seeds the list, the
 * pages as a value whose type leaves `undefined` out or a function whose
 * return type does. {@link injectInfiniteQuery} gives a
 * {@link DefinedInfiniteQueryResult} for such a list, and an
 * {@link infiniteQueryOptions} definition keeps this type. Written as the
 * return type of a method, it takes a key type with {@link DataTag} too.
 *
 * @typeParam TPage - Type of one page, as `queryFn` resolves it.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TData - Type of what `select` gives: the pages without one.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 * @typeParam TPageParam - Type of the param each page is fetched with.
 */
export type DefinedInitialDataInfiniteOptions<
  TPage,
  TError = DefaultError,
  TData = InfiniteData<TPage>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
> = InfiniteQueryOptions<TPage, TError, TData, TQueryKey, TPageParam> & {
  initialData:
    | InfiniteData<TPage, TPageParam>
    | (() => InfiniteData<TPage, TPageParam>)
}

/**
 * Reactive result returned by {@link injectInfiniteQuery}: a query's result
 * (see {@link QueryResult}), whose data is the pages, or what `select` makes of
 * them, and what fetches the pages around them. Every field but the functions
 * is a signal (see {@link InfiniteQuerySignals}).
 *
 * It's a union of the list's statuses, so a check that's `false` narrows it
 * too. After `@if (todos.isPending())` and `@else if (todos.isError())`, the
 * last `@else` has the pages.
 */
export type InfiniteQueryResult<
  TData = InfiniteData<unknown>,
  TError = DefaultError,
> =
  | InStatus<InfiniteQuerySignals<TData, TError>, { status: 'pending' }>
  | InStatus<
      InfiniteQuerySignals<TData, TError>,
      { status: 'error'; error: TError }
    >
  | InStatus<
      InfiniteQuerySignals<TData, TError>,
      { status: 'success'; data: TData }
    >

/**
 * The signals and functions of an {@link InfiniteQueryResult}, whatever its
 * status. An interface can extend this type, but not that union.
 */
// isSuccess and isError are those of QueryResult, and narrow a list all the
// same: in a union, a check keeps the members that fit it, with all they have.
export type InfiniteQuerySignals<
  TData = InfiniteData<unknown>,
  TError = DefaultError,
> = Omit<QueryResult<TData, TError>, 'isPending'> & {
  /**
   * Whether status is `'pending'` (no pages yet). Where it's `false`, it
   * narrows the result to the other two statuses (see
   * {@link InfiniteQueryResult}).
   */
  isPending: StatusCheck<QueryResult<TData, TError>, { status: 'pending' }>
  /**
   * Fetches the page after the last one, with the param `getNextPageParam`
   * gives, and adds it to the pages. A fetch of the query already in flight
   * is waited for instead, and no page is added: call it again once that
   * one is done. With no next page it does nothing, and with no pages yet it
   * fetches the first one. Resolves with `data` and `error` as the signals
   * hold them once done; it never rejects unless `throwOnError` is set (see
   * {@link RefetchOptions}): a failure shows in `error`. With
   * `throwOnError`, it rejects when the fetch it waits for fails, a refetch
   * of the list included. While `optionsFn` throws, it throws that error,
   * like `refetch()` does.
   */
  fetchNextPage: (options?: Pick<RefetchOptions, 'throwOnError'>) => Promise<{
    data: TData | undefined
    error: TError | null
  }>
  /**
   * Fetches the page before the first one, with the param
   * `getPreviousPageParam` gives, and adds it to the pages, as
   * `fetchNextPage()` does the next one.
   */
  fetchPreviousPage: (
    options?: Pick<RefetchOptions, 'throwOnError'>,
  ) => Promise<{
    data: TData | undefined
    error: TError | null
  }>
  /**
   * Whether there is a page after the last one: `getNextPageParam` gives a
   * param for it. `false` while there are no pages.
   */
  hasNextPage: Signal<boolean>
  /**
   * Whether there is a page before the first one: `getPreviousPageParam`
   * gives a param for it. `false` while there are no pages, and without
   * `getPreviousPageParam`.
   */
  hasPreviousPage: Signal<boolean>
  /** Whether the fetch in flight is that of the next page. */
  isFetchingNextPage: Signal<boolean>
  /** Whether the fetch in flight is that of the previous page. */
  isFetchingPreviousPage: Signal<boolean>
  /**
   * Whether the query failed fetching the next page: `isError()` is `true`,
   * and the pages it had stay. Also `true` while the next page loads with
   * the query still in `'error'`, until that fetch lands, as `isError()` is:
   * check `isFetchingNextPage()` first.
   */
  isFetchNextPageError: Signal<boolean>
  /**
   * Whether the query failed fetching the previous page: `isError()` is
   * `true`, and the pages it had stay. Also `true` while the previous page
   * loads with the query still in `'error'`, until that fetch lands, as
   * `isError()` is: check `isFetchingPreviousPage()` first.
   */
  isFetchPreviousPageError: Signal<boolean>
}

/**
 * The result {@link injectInfiniteQuery} gives for a list whose `initialData`
 * always seeds it (see {@link DefinedInitialDataInfiniteOptions}): an
 * {@link InfiniteQueryResult} with `data()` of the type `TData` rather than
 * `TData | undefined`. It fits wherever an `InfiniteQueryResult` does.
 */
// 'pending' stays among the statuses, though such a list is never pending: a
// template that compares status() with it still compiles.
export type DefinedInfiniteQueryResult<
  TData = InfiniteData<unknown>,
  TError = DefaultError,
> =
  | InStatus<SeededSignals<TData, TError>, { status: 'pending' }>
  | InStatus<SeededSignals<TData, TError>, { status: 'error'; error: TError }>
  | InStatus<SeededSignals<TData, TError>, { status: 'success' }>

// What such a list holds in every status: data and isError are those of a
// seeded query, so that the list fits where one of its pages does. Not
// exported, so that the API docs don't list it as a type of its own.
type SeededSignals<TData, TError> = Omit<
  InfiniteQuerySignals<TData, TError>,
  'data' | 'isError'
> &
  Pick<DefinedQueryResult<TData, TError>, 'data' | 'isError'>

/** Default query options applied to every query unless overridden per-query. */
export interface DefaultQueryOptions {
  // A function of the query has only a plain function type here, without the
  // method that StaleTimeValue, RefetchOnValue and QueryBooleanOption add for
  // narrower keys, which a default never has: a default serves every query, so
  // a function written for one query's data or error type mustn't fit. A
  // default's function gets the error typed DefaultError, the error type of
  // a query that names none, so one typed with those types and no type
  // arguments fits.
  /**
   * How long fetched data is considered fresh, in ms, or `'static'`. Defaults
   * to `0`.
   */
  staleTime?:
    | number
    | 'static'
    | ((query: QuerySnapshot<unknown, DefaultError>) => number | 'static')
  /**
   * How long a query stays in the cache once nothing uses it, in ms. Defaults
   * to 5 minutes. It applies to queries that `query()`, `infiniteQuery()` and
   * `fetchQuery()` prefetch and `setQueryData()` writes too.
   */
  gcTime?: number
  /**
   * Retry policy on failure: a boolean, a count, or a predicate. Defaults to
   * `3`, or to `0` on the server; a value set here applies there too.
   */
  retry?: RetryValue<DefaultError>
  /** Delay between retries, in ms or a function of the attempt. */
  retryDelay?: RetryDelayValue<DefaultError>
  /** Whether new data keeps the parts of the cached data that didn't change. Defaults to `true`. */
  structuralSharing?: StructuralSharingValue<unknown>
  /** Whether queries refetch when the user comes back to the page. Defaults to `true`. */
  refetchOnWindowFocus?:
    | boolean
    | 'always'
    | ((query: QuerySnapshot<unknown, DefaultError>) => boolean | 'always')
  /** Whether queries refetch when the network comes back. Defaults to `true`. */
  refetchOnReconnect?:
    | boolean
    | 'always'
    | ((query: QuerySnapshot<unknown, DefaultError>) => boolean | 'always')
  /**
   * Whether queries refetch the data they hold when a component starts
   * showing them. Defaults to `true`.
   */
  refetchOnMount?:
    | boolean
    | 'always'
    | ((query: QuerySnapshot<unknown, DefaultError>) => boolean | 'always')
  /**
   * Whether queries that failed with no data are fetched again when a
   * component starts showing them. Defaults to `true`.
   */
  retryOnMount?:
    | boolean
    | ((query: QuerySnapshot<unknown, DefaultError>) => boolean)
  /** Whether queries keep polling while the page is hidden. Defaults to `false`. */
  refetchIntervalInBackground?: boolean
}

/**
 * Default mutation options applied to every mutation. A mutation's own value
 * replaces the default for that field only; a field it leaves `undefined`
 * keeps the default.
 *
 * The hooks run in the injection context of the injector that provides the
 * client, so they can call `inject()` before their first `await`. Once that
 * injector is destroyed, or the app it's part of is torn down, they no longer
 * run.
 */
export interface DefaultMutationOptions {
  /** Retry policy on failure. Defaults to `0`: writes aren't retried. */
  retry?: RetryValue<DefaultError>
  /** Delay between retries, in ms or a function of the attempt. */
  retryDelay?: RetryDelayValue<DefaultError>
  /** Runs after a successful write, for a mutation without its own `onSuccess`. */
  onSuccess?: (
    data: unknown,
    variables: unknown,
    context: unknown,
  ) => Promise<unknown> | unknown
  /**
   * Runs after a failed write or `onMutate`, or once `clear()` cancels a run
   * that waits in its scope (see {@link CancelledError}), for a mutation
   * without its own `onError`.
   */
  onError?: (
    error: DefaultError,
    variables: unknown,
    context: unknown,
  ) => Promise<unknown> | unknown
  /** Runs after success or error, for a mutation without its own `onSettled`. */
  onSettled?: (
    data: unknown,
    error: DefaultError | null,
    variables: unknown,
    context: unknown,
  ) => Promise<unknown> | unknown
}

/** Application-wide defaults configured via {@link withDefaultOptions}. */
export interface DefaultOptions {
  /** Defaults applied to all queries. */
  queries?: DefaultQueryOptions
  /** Defaults applied to all mutations. */
  mutations?: DefaultMutationOptions
}
