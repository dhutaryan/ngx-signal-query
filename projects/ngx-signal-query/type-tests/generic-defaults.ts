// Type tests for the defaults of the generics: compiled by `pnpm test:types`,
// never run. A type needs no more type arguments than TanStack Query's does:
// the data type alone, or none for code that works with any data.
import type { HttpClient } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import {
  injectMutation,
  injectMutationState,
  injectQuery,
  withDefaultOptions,
  withMutationCache,
  type DefinedInfiniteQueryResult,
  type DefinedInitialDataOptions,
  type DefinedQueryResult,
  type InfinitePageOptions,
  type InfiniteQueryFunction,
  type InfiniteQueryOptions,
  type InfiniteQueryResult,
  type MutateOptions,
  type MutationOptions,
  type MutationResult,
  type MutationState,
  type PlaceholderDataFunction,
  type QueryBooleanOption,
  type QueryFunction,
  type QueryKey,
  type QueryOptions,
  type QueryResult,
  type QueryState,
  type RefetchIntervalValue,
  type RefetchOnValue,
  type StaleTimeValue,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }

declare const http: HttpClient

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

// A run's state without type arguments is that of any run: its types are
// unknown, as they are in the snapshot that select and the cache callbacks
// get. So it takes every state the library hands out.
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
  MutationState<unknown, unknown, unknown, unknown>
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

expectTypeOf<QueryResult>().toEqualTypeOf<QueryResult<unknown, Error>>()
expectTypeOf<DefinedQueryResult>().toEqualTypeOf<
  DefinedQueryResult<unknown, Error>
>()
expectTypeOf<QueryState>().toEqualTypeOf<QueryState<unknown, Error>>()
expectTypeOf<QueryOptions>().toEqualTypeOf<
  QueryOptions<unknown, Error, QueryKey>
>()
expectTypeOf<DefinedInitialDataOptions>().toEqualTypeOf<
  DefinedInitialDataOptions<unknown, Error, QueryKey>
>()
expectTypeOf<QueryFunction>().toEqualTypeOf<QueryFunction<unknown, QueryKey>>()
expectTypeOf<PlaceholderDataFunction>().toEqualTypeOf<
  PlaceholderDataFunction<unknown, unknown, QueryKey>
>()

// An option that takes a function of the query can be written once for any
// query, and given to withDefaultOptions too, or typed with the data alone.
// Its error type defaults to unknown: a default's function gets any query.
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

expectTypeOf<RefetchIntervalValue<Todo[]>>().toEqualTypeOf<
  RefetchIntervalValue<Todo[], unknown, QueryKey>
>()
expectTypeOf<QueryBooleanOption>().toEqualTypeOf<
  QueryBooleanOption<unknown, unknown, QueryKey>
>()
expectTypeOf<StaleTimeValue>().toEqualTypeOf<
  StaleTimeValue<unknown, unknown, QueryKey>
>()
expectTypeOf<RefetchIntervalValue>().toEqualTypeOf<
  RefetchIntervalValue<unknown, unknown, QueryKey>
>()
expectTypeOf<RefetchOnValue>().toEqualTypeOf<
  RefetchOnValue<unknown, unknown, QueryKey>
>()

// Infinite queries

expectTypeOf<InfiniteQueryOptions>().toEqualTypeOf<
  InfiniteQueryOptions<unknown, Error, QueryKey, unknown>
>()
expectTypeOf<InfiniteQueryResult>().toEqualTypeOf<
  InfiniteQueryResult<unknown, Error, unknown>
>()
expectTypeOf<DefinedInfiniteQueryResult>().toEqualTypeOf<
  DefinedInfiniteQueryResult<unknown, Error, unknown>
>()
expectTypeOf<InfiniteQueryFunction>().toEqualTypeOf<
  InfiniteQueryFunction<unknown, QueryKey, unknown>
>()
expectTypeOf<InfinitePageOptions>().toEqualTypeOf<
  InfinitePageOptions<unknown, unknown>
>()
