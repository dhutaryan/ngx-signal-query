import type { Observable } from 'rxjs'

import type {
  DefaultError,
  DefinedQueryResult,
  QueryFunction,
  QueryFunctionContext,
  QueryOptions,
  QueryResult,
  RetryDelayValue,
  RetryValue,
} from './types'

/** Options for {@link injectQueries}. */
export interface InjectQueriesOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
> {
  /**
   * One {@link QueryOptions} per query to run. The array may change between
   * evaluations: queries are matched to the previous set by `queryKey`, so a
   * new key starts a query and a missing key ends one.
   */
  queries: ReadonlyArray<QueryOptions<TQueryFnData, TError, TData>>
}

// The types of one query in the list, read off its options as they're
// written. They're the ones that injectQuery gives the same options, so a
// list may hold different queries, each with its own types.

// Options whose key may have any type. A function such as `enabled` gets the
// key, the data and the error in one object, and TypeScript wants all three to
// fit in the same direction. The functions of a definition may take a narrower
// key, its own, and a wider error, such as Error in a list of
// HttpErrorResponse: with a key type here, they would fit in neither.
type OptionsOfAnyKey<TQueryFnData, TError, TData> = QueryOptions<
  TQueryFnData,
  TError,
  TData,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any
>

// The type of the query's data in the cache: what queryFn resolves, or a
// wider type when initialData needs one. When queryFn returns any, initialData
// and select say the type. The other functions don't count: they may have got
// the data type of another query.
type QueryFnDataOf<TQuery> = TQuery extends {
  queryFn: (context: never) => infer TReturn
}
  ? IsAny<TReturn> extends true
    ? TQuery extends Pick<
        QueryOptions<infer TQueryFnData, never, unknown>,
        'initialData' | 'select'
      >
      ? TQueryFnData
      : unknown
    : TReturn extends
          | Observable<infer TQueryFnData>
          | Promise<infer TQueryFnData>
      ? TQuery extends { initialData: infer TSeed | (() => infer TSeed) }
        ? SeededData<TQueryFnData, TSeed>
        : TQueryFnData
      : unknown
  : unknown

// Whether a type is any, the only one whose intersection with 1 takes a 0.
type IsAny<T> = 0 extends 1 & T ? true : false

// The wider of the two types, with null if either has it. An initialData of
// an unrelated type doesn't change the type, and is an error in the list.
//
// They're compared as what a function returns. In an app's own function over
// the type of the data, TypeScript puts off `TSeed extends TQueryFnData` until
// a call says the type, and the function wouldn't know what data() gives.
type SeededData<TQueryFnData, TSeed> =
  (() => NonNullable<TSeed>) extends () => TQueryFnData
    ? TQueryFnData | (TSeed & null)
    : (() => NonNullable<TQueryFnData>) extends () => TSeed
      ? Exclude<TSeed, undefined> | Extract<TQueryFnData, null>
      : TQueryFnData

// The type of data(): what select gives, or the query's data without one.
type DataOf<TQuery> = TQuery extends { select?: undefined }
  ? QueryFnDataOf<TQuery>
  : TQuery extends { select?: (data: never) => infer TData }
    ? TData
    : QueryFnDataOf<TQuery>

// The error type that the query's functions name, or TError when they name
// none. TypeScript infers unknown for none, but unknown may be a name too. It
// is one when a retry or a retryDelay takes the error, as those of a
// definition do. (The check has a queryKey because a type whose fields are all
// optional doesn't fit a query that sets none of them.)
//
// The functions may name different types: one written before the retry gets its
// types before TypeScript has seen the retry. Then the retry decides, or else
// the retryDelay.
type ErrorOf<TQuery, TError> = [TQuery] extends [
  OptionsOfError<infer TOwnError>,
]
  ? [TQuery] extends [
      {
        queryKey: unknown
        retry?: boolean | number | ((failureCount: number) => boolean)
        retryDelay?: number | ((failureCount: number) => number)
      },
    ]
    ? unknown extends TOwnError
      ? TError
      : TOwnError
    : TOwnError
  : [TQuery] extends [OptionsOfError<RetryError<TQuery>>]
    ? RetryError<TQuery>
    : [TQuery] extends [OptionsOfError<RetryDelayError<TQuery>>]
      ? RetryDelayError<TQuery>
      : TError

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OptionsOfError<TError> = OptionsOfAnyKey<any, TError, unknown>

type RetryError<TQuery> = TQuery extends { retry?: RetryValue<infer TError> }
  ? TError
  : unknown

type RetryDelayError<TQuery> = TQuery extends {
  retryDelay?: RetryDelayValue<infer TError>
}
  ? TError
  : unknown

// The result. Its data() has no undefined when initialData always seeds the
// query.
type ResultOf<TQuery, TError> = TQuery extends { initialData: infer TSeed }
  ? SeededResult<
      DataOf<TQuery>,
      ErrorOf<TQuery, TError>,
      Exclude<QueryFnDataOf<TQuery>, undefined>,
      TSeed
    >
  : QueryResult<DataOf<TQuery>, ErrorOf<TQuery, TError>>

// Compared as what a function returns, as in SeededData.
type SeededResult<TData, TError, TSeedData, TSeed> =
  (() => TSeed) extends () => TSeedData | (() => TSeedData)
    ? DefinedQueryResult<TData, TError>
    : QueryResult<TData, TError>

// One result per query.
type ResultsOf<TOptions, TError> = TOptions extends {
  queries: infer TQueries extends readonly unknown[]
}
  ? { -readonly [K in keyof TQueries]: ResultOf<TQueries[K], TError> }
  : never

/**
 * The results of `injectQueries`, read off the options function in the call,
 * TOptionsFn. It's `never` when type arguments are written out: then all
 * results have those types.
 *
 * The last type is for a result that is declared, such as
 * `Signal<Array<QueryResult<Todo>>>`. TypeScript infers from it what the
 * functions written in the list take (TListData and TListError), and what a
 * fetch without a type of its own gives (TQueryFnData).
 *
 * @internal
 */
export type QueriesResults<
  TQueryFnData,
  TError,
  TData,
  TOptionsFn,
  TListData,
  TListError,
> = [TOptionsFn] extends [never]
  ? Array<QueryResult<TData, TError>>
  : TOptionsFn extends () => infer TOptions
    ? ResultsOf<TOptions, TError>
    : Array<QueryResult<TQueryFnData | TListData, TListError>>

/**
 * The options function of `injectQueries`: a union of three types with a job
 * each.
 * - The first one types the functions written in the list, such as a `select`.
 *   Every function has a `length`, so TypeScript infers `number` for
 *   TInferring, and this type is gone: a length can't be a number and a word
 *   at once.
 * - From the second one, behind a condition that never holds, TypeScript infers
 *   TOptionsFn, TListData and TListError.
 * - The third one tells right options from wrong ones. NoInfer, as TypeScript
 *   would otherwise give TListError the widest error type in the list.
 *
 * TInferring stays `never` when type arguments are written out.
 *
 * @internal
 */
export type QueriesOptionsFn<
  TQueryFnData,
  TData,
  TOptionsFn,
  TListData,
  TListError,
  TInferring,
> =
  | ((() => {
      queries: ListOf<Hint<TQueryFnData, TData, TListData, TListError>>
    }) & { length: TInferring } & { length: 'hint' })
  | (TOptionsFn extends never
      ?
          | TOptionsFn
          | (() => {
              queries: ListOf<QueryOptions<TListData, TListError, TData>>
            })
      : never)
  | AcceptedOptionsFn<TListData, NoInfer<TListError>, TData, TOptionsFn>

// A tuple rather than an array: TypeScript then keeps the place of each query
// in a list written out.
type ListOf<TQuery> = [TQuery, ...TQuery[]]

// The types for the functions of a query written in the list. They're the same
// for the whole list, so a function of a query with other types is an error.
// queryOptions gives it the right ones.
//
// queryFn isn't told the data type of the list: a fetch that doesn't say what
// it gives, such as `get(url)` or `fetch(url).then(…)`, would take it for its
// own. It's told a type that is declared or written out, TQueryFnData, and
// without one that it may give anything. The last type of queryFn, behind a
// condition that never holds, is for TypeScript to infer TListData from.
//
// initialData is told a type only when one is declared or written out (see
// SeedHint).
type Hint<TQueryFnData, TData, TListData, TListError> = Omit<
  QueryOptions<TListData, TListError, TData> & { [hint]: true },
  'queryFn' | 'initialData'
> & {
  queryFn:
    | QueryFunction<NoInfer<TQueryFnData>>
    | (unknown extends TQueryFnData ? AnyFetch : never)
    | (TListData extends never ? QueryFunction<TListData> : never)
} & SeedHint<TQueryFnData>

// A queryFn that may give anything. Without it, TypeScript would add unknown to
// what a `fetch(url).then(…)` in an `ids.map(…)` gives. It has a name because
// right after `unknown extends TQueryFnData ?`, TypeScript takes the word
// unknown for TQueryFnData.
type AnyFetch = (context: QueryFunctionContext) => unknown

// The type for an initialData when one is declared or written out. Without one,
// it's gone while TypeScript infers the types of a `queryOptions(…)` in the
// list: that would take the `() => undefined` that an initialData may be for
// the type of its data.
type SeedHint<TQueryFnData> = [TQueryFnData] extends [never]
  ? unknown
  : Pick<QueryOptions<NoInfer<TQueryFnData>>, 'initialData'>

// Keeps TypeScript from inferring the types of a whole query from the rest of
// its Hint: it infers nothing between two types that each have a field the
// other one lacks, here `hint` and queryFn. As a symbol that isn't exported,
// `hint` doesn't come up among the options that an editor suggests.
declare const hint: unique symbol

// - With type arguments written out, options of these types.
// - Without them, options that fit each query's own types.
// - For `Parameters<typeof injectQueries>`, which has no options function to
//   check, options of any data.
//
// In an app's own function, a list may be of a type parameter, such as
// `T extends ReadonlyArray<QueryOptions<any, any, any>>`. It has no queries to
// check yet, only any for their data and for what a select gives, and goes by
// the first rule.
type AcceptedOptionsFn<TQueryFnData, TError, TData, TOptionsFn> = [
  TOptionsFn,
] extends [never]
  ? OneTypeOptionsFn<TQueryFnData, TError, TData>
  :
      | (TOptionsFn extends () => infer TOptions
          ? () => ValidOptions<TOptions>
          : () => InjectQueriesOptions<unknown>)
      | ([IsAny<TQueryFnData>, IsAny<TData>] extends [true, true]
          ? OneTypeOptionsFn<TQueryFnData, TError, TData>
          : never)

type ValidOptions<TOptions> = TOptions extends {
  queries: infer TQueries extends readonly unknown[]
}
  ? {
      /** One {@link QueryOptions} per query to run. */
      queries: { [K in keyof TQueries]: ValidQuery<TQueries[K]> }
    }
  : InjectQueriesOptions<unknown>

type ValidQuery<TQuery> = TQuery extends unknown
  ? ListedOptions<
      QueryFnDataOf<TQuery>,
      ErrorOf<TQuery, DefaultError>,
      DataOf<TQuery>
    >
  : never

type OneTypeOptionsFn<TQueryFnData, TError, TData> = (() => {
  /** One {@link QueryOptions} per query to run. */
  queries: ReadonlyArray<ListedOptions<TQueryFnData, TError, TData>>
}) &
  NoHint

// The options of a query in the list. Its functions may take any key, but
// queryKey has to be one. A queryFn with a key of its own fits as it is (see
// QueryFunction).
type ListedOptions<TQueryFnData, TError, TData> = Omit<
  OptionsOfAnyKey<TQueryFnData, TError, TData>,
  'queryKey' | 'queryFn'
> &
  Pick<QueryOptions<TQueryFnData>, 'queryKey' | 'queryFn'>

// Fits any options function, as `T | unknown` is unknown. A type that has a
// signature with type parameters and one without gives the functions in the
// list no types, which leaves them to Hint. TypeScript also checks the call
// once before it types those functions. A list of different queries, which
// isn't of one type, gets through that check for the same reason.
type NoHint = <T>() => T | unknown
