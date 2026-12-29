// Type tests for the defaults of the generics: compiled by `pnpm test:types`,
// never run. A type needs no more type arguments than TanStack Query's does:
// the data type alone, or none for code that works with any data.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import {
  injectMutation,
  injectMutationState,
  injectQuery,
  withDefaultOptions,
  withMutationCache,
  withQueryCache,
  type DefinedInfiniteQueryResult,
  type DefinedInitialDataOptions,
  type DefinedQueryResult,
  type InfiniteData,
  type InfinitePageOptions,
  type InfiniteQueryFunction,
  type InfiniteQueryOptions,
  type InfiniteQueryResult,
  type InfiniteQuerySignals,
  type MutateOptions,
  type MutationOptions,
  type MutationResult,
  type MutationSnapshot,
  type MutationState,
  type PlaceholderDataFunction,
  type QueryBooleanOption,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
  type QueryOptions,
  type QueryResult,
  type QuerySnapshot,
  type QueryState,
  type RefetchIntervalValue,
  type RefetchOnValue,
  type StaleTimeValue,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }

declare const http: HttpClient
declare const client: QueryClient

// Mutations

// A field that holds a mutation can be typed with its data alone: the other
// types default to those of injectMutation, an Error and no variables. So it
// takes a mutation given the data type, or one made apart, and its calls
// leave the variables out.
const save: MutationResult<Todo> = injectMutation<Todo>(() => ({
  mutationFn: () => http.post<Todo>('/api/todos/save', null),
}))
const refresh = injectMutation(() => ({
  mutationFn: () => http.post<Todo[]>('/api/todos/refresh', null),
}))
const refreshing: MutationResult<Todo[]> = refresh

save.mutate()
refreshing.mutate()

expectTypeOf<MutationResult>().toEqualTypeOf<
  MutationResult<unknown, Error, void, unknown>
>()
expectTypeOf<MutationOptions>().toEqualTypeOf<
  MutationOptions<unknown, Error, void, unknown>
>()
expectTypeOf<MutateOptions>().toEqualTypeOf<
  MutateOptions<unknown, Error, void, unknown>
>()

// A run's state without type arguments is typed for any run, as it is in the
// snapshot that select and the cache callbacks get: the error is an Error, and
// the other types are unknown. So it takes each of the states below.
declare function describeRun(run: MutationState): string

injectMutationState()().map(describeRun)
injectMutationState(() => ({ select: (mutation) => mutation.state }))().map(
  describeRun,
)
withMutationCache({
  onError: (_error, _variables, _context, mutation) =>
    describeRun(mutation.state),
})

expectTypeOf<MutationState>().toEqualTypeOf<
  MutationState<unknown, Error, unknown, unknown>
>()
expectTypeOf<MutationSnapshot>().toEqualTypeOf<
  MutationSnapshot<unknown, Error, unknown, unknown>
>()

// Queries

// A parameter that takes any query's result needs no type arguments.
declare function showStatus(query: QueryResult): void

showStatus(
  injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
  })),
)

// Nor does one that takes the snapshot of a query that names no error type:
// the cache callbacks and the events hand every query over that way.
declare function isSilent(query: QuerySnapshot): boolean

withQueryCache({ onError: (_error, query) => isSilent(query) })
client.queryEvents.subscribe((event) => isSilent(event.query))

// A placeholder function typed with the data alone can pass its query on to
// such a function, and fits a query of any error type.
const keepUnlessSilent: PlaceholderDataFunction<Todo[]> = (
  previousData,
  previousQuery,
) => (previousQuery && isSilent(previousQuery) ? undefined : previousData)

injectQuery<Todo[], { code: string }>(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  placeholderData: keepUnlessSilent,
}))

expectTypeOf<QueryResult>().toEqualTypeOf<QueryResult<unknown, Error>>()
expectTypeOf<DefinedQueryResult>().toEqualTypeOf<
  DefinedQueryResult<unknown, Error>
>()
expectTypeOf<QueryState>().toEqualTypeOf<QueryState<unknown, Error>>()
expectTypeOf<QuerySnapshot>().toEqualTypeOf<
  QuerySnapshot<unknown, Error, QueryKey>
>()
expectTypeOf<QueryOptions>().toEqualTypeOf<
  QueryOptions<unknown, Error, unknown, QueryKey>
>()
expectTypeOf<DefinedInitialDataOptions>().toEqualTypeOf<
  DefinedInitialDataOptions<unknown, Error, unknown, QueryKey>
>()
// Without a select, what it gives is the query's data.
expectTypeOf<QueryOptions<Todo[]>>().toEqualTypeOf<
  QueryOptions<Todo[], Error, Todo[], QueryKey>
>()
expectTypeOf<QueryFunction>().toEqualTypeOf<QueryFunction<unknown, QueryKey>>()
expectTypeOf<PlaceholderDataFunction>().toEqualTypeOf<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  PlaceholderDataFunction<unknown, any, QueryKey>
>()

// An option that takes a function of the query can be written once for any
// query whose error is an Error, and given to withDefaultOptions too, or typed
// with the data alone: its error type defaults to Error, like the query's own.
const unlessFailed: QueryBooleanOption = ({ state }) => state.status !== 'error'
const staticOnceLoaded: StaleTimeValue = ({ state }) =>
  state.status === 'success' ? 'static' : 0
const focusUnlessFailed: RefetchOnValue = ({ state }) =>
  state.status !== 'error'
const pollUntilFilled: RefetchIntervalValue<Todo[]> = ({ state }) =>
  state.data?.length ? false : 1_000

injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  enabled: unlessFailed,
  retryOnMount: unlessFailed,
  staleTime: staticOnceLoaded,
  refetchOnWindowFocus: focusUnlessFailed,
  refetchInterval: pollUntilFilled,
}))

withDefaultOptions({
  queries: {
    retryOnMount: unlessFailed,
    staleTime: staticOnceLoaded,
    refetchOnWindowFocus: focusUnlessFailed,
  },
})

// Typed with the data alone, each of the four types leaves the query's error
// type as it is.
const unlessTodosFailed: QueryBooleanOption<Todo[]> = ({ state }) =>
  state.status !== 'error'
const staticOnceFilled: StaleTimeValue<Todo[]> = ({ state }) =>
  state.data?.length ? 'static' : 0
const focusUntilFilled: RefetchOnValue<Todo[]> = ({ state }) =>
  !state.data?.length

const filled = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  enabled: unlessTodosFailed,
  staleTime: staticOnceFilled,
  refetchOnWindowFocus: focusUntilFilled,
  refetchInterval: pollUntilFilled,
}))

expectTypeOf(filled.error()).toEqualTypeOf<Error | null>()

// So does a function whose parameter is typed by hand, with the data alone or
// with no type arguments.
const typedByHand = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  enabled: (query: QuerySnapshot<Todo[]>) => query.state.status !== 'error',
  refetchOnWindowFocus: (query: QuerySnapshot) =>
    query.state.status !== 'error',
}))

expectTypeOf(typedByHand.error()).toEqualTypeOf<Error | null>()

// Given an error type, each of the four types gives the query that error type,
// like the query's own type arguments do.
const staticUnlessDown: StaleTimeValue<Todo[], HttpErrorResponse> = ({
  state,
}) => (state.error?.status === 503 ? 0 : 'static')
const pollWhileDown: RefetchIntervalValue<Todo[], HttpErrorResponse> = ({
  state,
}) => (state.error?.status === 503 ? 5_000 : false)
const focusUnlessMissing: RefetchOnValue<Todo[], HttpErrorResponse> = ({
  state,
}) => state.error?.status !== 404
const unlessMissing: QueryBooleanOption<Todo[], HttpErrorResponse> = ({
  state,
}) => state.error?.status !== 404

expectTypeOf(
  injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
    staleTime: staticUnlessDown,
  })).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
    refetchInterval: pollWhileDown,
  })).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
    refetchOnWindowFocus: focusUnlessMissing,
  })).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
    enabled: unlessMissing,
  })).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

expectTypeOf<RefetchIntervalValue<Todo[]>>().toEqualTypeOf<
  RefetchIntervalValue<Todo[], Error, QueryKey>
>()
expectTypeOf<QueryBooleanOption>().toEqualTypeOf<
  QueryBooleanOption<unknown, Error, QueryKey>
>()
expectTypeOf<StaleTimeValue>().toEqualTypeOf<
  StaleTimeValue<unknown, Error, QueryKey>
>()
expectTypeOf<RefetchIntervalValue>().toEqualTypeOf<
  RefetchIntervalValue<unknown, Error, QueryKey>
>()
expectTypeOf<RefetchOnValue>().toEqualTypeOf<
  RefetchOnValue<unknown, Error, QueryKey>
>()

// Infinite queries

expectTypeOf<InfiniteQueryOptions>().toEqualTypeOf<
  InfiniteQueryOptions<unknown, Error, InfiniteData<unknown>, QueryKey, unknown>
>()
// Without a select, what it gives is the pages.
expectTypeOf<InfiniteQueryOptions<Todo[]>>().toEqualTypeOf<
  InfiniteQueryOptions<Todo[], Error, InfiniteData<Todo[]>, QueryKey, unknown>
>()
expectTypeOf<InfiniteQueryResult>().toEqualTypeOf<
  InfiniteQueryResult<InfiniteData<unknown>, Error>
>()
expectTypeOf<InfiniteQuerySignals>().toEqualTypeOf<
  InfiniteQuerySignals<InfiniteData<unknown>, Error>
>()
expectTypeOf<DefinedInfiniteQueryResult>().toEqualTypeOf<
  DefinedInfiniteQueryResult<InfiniteData<unknown>, Error>
>()
expectTypeOf<InfiniteQueryFunction>().toEqualTypeOf<
  InfiniteQueryFunction<unknown, QueryKey, unknown>
>()
expectTypeOf<InfinitePageOptions>().toEqualTypeOf<
  InfinitePageOptions<unknown, unknown>
>()
