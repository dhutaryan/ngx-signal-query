// Type tests for injectQuery: compiled by `pnpm test:types`, never run.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { computed, type Injector, type Signal } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  injectQuery,
  keepPreviousData,
  queryOptions,
  withDefaultOptions,
  type DefinedQueryResult,
  type FetchStatus,
  type PlaceholderDataFunction,
  type QueryBooleanOption,
  type QueryKey,
  type QueryResult,
  type QuerySnapshot,
  type QueryState,
  type QueryStatus,
  type RefetchIntervalValue,
  type RefetchOnValue,
  type RefetchOptions,
  type RetryOnMountValue,
  type StaleTimeValue,
} from 'ngx-signal-query'

type Todo = { id: number; title: string; done: boolean }
type Ticket = { id: number; status: 'open' | 'done' }

declare const http: HttpClient
declare const id: number

// The data type comes from queryFn.
const todos = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
}))

expectTypeOf(todos.data()).toEqualTypeOf<Todo[] | undefined>()

// Whether a fetch has landed, at all or since the component started showing
// the query.
expectTypeOf(todos.isFetched()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchedAfterMount()).toEqualTypeOf<boolean>()

// What the fetch is doing, which failure the query shows, whether the options
// leave it enabled, and when its fetches failed.
expectTypeOf(todos.fetchStatus()).toEqualTypeOf<FetchStatus>()
expectTypeOf(todos.isRefetching()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isLoadingError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isRefetchError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isEnabled()).toEqualTypeOf<boolean>()
expectTypeOf(todos.errorUpdatedAt()).toEqualTypeOf<number>()
expectTypeOf(todos.errorUpdateCount()).toEqualTypeOf<number>()

// 'paused' is in the type, though nothing sets it.
expectTypeOf<FetchStatus>().toEqualTypeOf<'fetching' | 'paused' | 'idle'>()

// refetch()

// It takes throwOnError and cancelRefetch, both optional. With or without
// them, it resolves with the data and the error.
expectTypeOf<RefetchOptions>().toEqualTypeOf<{
  throwOnError?: boolean
  cancelRefetch?: boolean
}>()
expectTypeOf(todos.refetch).parameters.toEqualTypeOf<
  [options?: RefetchOptions]
>()
expectTypeOf(
  todos.refetch({ throwOnError: true, cancelRefetch: false }),
).resolves.toEqualTypeOf<{ data: Todo[] | undefined; error: Error | null }>()

// A misspelt option is an error, and so is a value of another type.
// @ts-expect-error -- not an option
todos.refetch({ throwOnErrors: true })
// @ts-expect-error -- not a boolean
todos.refetch({ cancelRefetch: 'no' })

// initialData

// A seed that's always there gives the query data from its first read, so
// data() has no undefined in its type: a value, or a function whose return
// type leaves undefined out.
declare const savedTodos: Todo[]

const seeded = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
}))

expectTypeOf(seeded.data()).toEqualTypeOf<Todo[]>()
// The other signals hold what a QueryResult's do, such as fetchStatus() and
// the error fields.
expectTypeOf(seeded.fetchStatus()).toEqualTypeOf<FetchStatus>()
expectTypeOf(seeded.isRefetchError()).toEqualTypeOf<boolean>()
expectTypeOf(seeded.errorUpdatedAt()).toEqualTypeOf<number>()

const seededLazily = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: () => savedTodos,
}))

expectTypeOf(seededLazily.data()).toEqualTypeOf<Todo[]>()

// The same with a Promise queryFn, with keepPreviousData, and with the
// generics written out.
const seededAsync = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: async () => savedTodos,
  initialData: savedTodos,
}))

expectTypeOf(seededAsync.data()).toEqualTypeOf<Todo[]>()

const seededPage = injectQuery(() => ({
  queryKey: ['todos', 2],
  queryFn: () => http.get<Todo[]>('/api/todos?page=2'),
  initialData: savedTodos,
  placeholderData: keepPreviousData,
}))

expectTypeOf(seededPage.data()).toEqualTypeOf<Todo[]>()

const seededTyped = injectQuery<Todo[]>(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
}))

expectTypeOf(seededTyped.data()).toEqualTypeOf<Todo[]>()

// The error type written out stays.
const seededWithError = injectQuery<Todo[], HttpErrorResponse>(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
}))

expectTypeOf(seededWithError.data()).toEqualTypeOf<Todo[]>()
expectTypeOf(seededWithError.error()).toEqualTypeOf<HttpErrorResponse | null>()

// So does the defined data, with an injector given for a query made outside
// an injection context.
declare const injector: Injector

const seededWithInjector = injectQuery(
  () => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
    initialData: savedTodos,
  }),
  { injector },
)

expectTypeOf(seededWithInjector.data()).toEqualTypeOf<Todo[]>()

// null seeds too: only undefined means no seed.
const noTodo = injectQuery(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo | null>(`/api/todos/${id}`),
  initialData: null,
}))

expectTypeOf(noTodo.data()).toEqualTypeOf<Todo | null>()

// A seed with fewer fields than queryFn's data widens the data type to the
// seed's, since initialData takes part in inferring it. Such a seed is always
// there too, so data() has no undefined. (The docs advise against seeding
// part of the data.)
const partlySeeded = injectQuery(() => ({
  queryKey: ['todo', 1],
  queryFn: () => http.get<Todo>('/api/todos/1'),
  initialData: { id: 1 },
}))

expectTypeOf(partlySeeded.data()).toEqualTypeOf<{ id: number }>()

// A seed that may be undefined leaves undefined in: a function that may
// return it, such as a lookup in a list another query holds, or a value that
// may be undefined, such as one a condition picks.
declare const cachedTodos: Todo[] | undefined

const fromList = injectQuery(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  initialData: () => cachedTodos?.find((todo) => todo.id === id),
}))

expectTypeOf(fromList.data()).toEqualTypeOf<Todo | undefined>()

const maybeSeeded = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: id > 0 ? savedTodos : undefined,
}))

expectTypeOf(maybeSeeded.data()).toEqualTypeOf<Todo[] | undefined>()

// status() and the flags give what they do for any query, so a check for
// 'pending' still compiles, and refetch() resolves with data that may be
// undefined, like any query's refetch().
expectTypeOf(seeded.status()).toEqualTypeOf<QueryStatus>()
expectTypeOf(seeded.isPending()).toEqualTypeOf<boolean>()
expectTypeOf(seeded.isLoading()).toEqualTypeOf<boolean>()
expectTypeOf(seeded.isPlaceholderData()).toEqualTypeOf<boolean>()
expectTypeOf(seeded.refetch).returns.resolves.toEqualTypeOf<{
  data: Todo[] | undefined
  error: Error | null
}>()

// Its type can be written out, and it fits where any query's result goes.
declare function showSaved(query: DefinedQueryResult<Todo[]>): void
declare function showAny(query: QueryResult<Todo[]>): void

showSaved(seeded)
showAny(seeded)

// A seed or a placeholder that doesn't fit is an error at the option.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- a seed of another type
  initialData: 'none',
}))

declare const savedTodo: Todo

injectQuery(() => ({
  queryKey: ['todo', 1],
  queryFn: () => http.get<Todo>('/api/todos/1'),
  initialData: savedTodo,
  // @ts-expect-error -- a placeholder missing fields
  placeholderData: { id: 1 },
}))

// The time of a seed looked up in another query's list can come from that
// query's state, which is undefined while the query isn't cached, so
// initialDataUpdatedAt's function may return undefined. A seed that it gives
// no time counts as fetched now, as one without initialDataUpdatedAt does.
declare const cachedList: QueryState<Todo[]> | undefined

injectQuery(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  initialData: () => cachedList?.data?.find((todo) => todo.id === id),
  initialDataUpdatedAt: () => cachedList?.dataUpdatedAt,
}))

injectQuery(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  initialData: () => cachedList?.data?.find((todo) => todo.id === id),
  // @ts-expect-error -- a time is a number of ms
  initialDataUpdatedAt: () => new Date(),
}))

// placeholderData

// keepPreviousData keeps the data type of queryFn.
const page = injectQuery(() => ({
  queryKey: ['todos', 2],
  queryFn: () => http.get<Todo[]>('/api/todos?page=2'),
  placeholderData: keepPreviousData,
}))

expectTypeOf(page.data()).toEqualTypeOf<Todo[] | undefined>()

// So does a definition spread with it, as when overriding per component.
const todosQuery = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
})
const pageFromDefinition = injectQuery(() => ({
  ...todosQuery,
  placeholderData: keepPreviousData,
}))

expectTypeOf(pageFromDefinition.data()).toEqualTypeOf<Todo[] | undefined>()

// A placeholder function gets the previous data with the data type.
const previous = injectQuery(() => ({
  queryKey: ['todos', 2],
  queryFn: () => http.get<Todo[]>('/api/todos?page=2'),
  placeholderData: (previousData) => {
    expectTypeOf(previousData).toEqualTypeOf<Todo[] | undefined>()

    return previousData
  },
}))

expectTypeOf(previous.data()).toEqualTypeOf<Todo[] | undefined>()

// It gets the query that data comes from too, with the key and error types of
// the options, so it can keep the data only for the same filter.
declare const status: () => 'open' | 'done'

const filtered = injectQuery(() => ({
  queryKey: ['todos', status(), 2],
  queryFn: () => http.get<Todo[]>(`/api/todos?status=${status()}&page=2`),
  placeholderData: (previousData, previousQuery) => {
    expectTypeOf(previousQuery).toEqualTypeOf<
      QuerySnapshot<Todo[], Error, Array<string | number>> | undefined
    >()

    return previousQuery?.queryKey[1] === status() ? previousData : undefined
  },
}))

expectTypeOf(filtered.data()).toEqualTypeOf<Todo[] | undefined>()

// A function written apart may take both parameters as required.
const sameStatus = (
  previousData: Todo[] | undefined,
  previousQuery: QuerySnapshot<Todo[], Error> | undefined,
) => (previousQuery?.queryKey[1] === status() ? previousData : undefined)

injectQuery(() => ({
  queryKey: ['todos', status()],
  queryFn: () => http.get<Todo[]>(`/api/todos?status=${status()}`),
  placeholderData: sameStatus,
}))

// One typed with the data alone leaves the error type to the query.
const keepTodos: PlaceholderDataFunction<Todo[]> = (previousData) =>
  previousData

const kept = injectQuery(() => ({
  queryKey: ['todos', status()],
  queryFn: () => http.get<Todo[]>(`/api/todos?status=${status()}`),
  placeholderData: keepTodos,
}))

expectTypeOf(kept.error()).toEqualTypeOf<Error | null>()

// A placeholder that fits the data type is taken as it is.
const preview = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  placeholderData: [{ id: 1, title: 'Buy milk', done: false }],
}))

expectTypeOf(preview.data()).toEqualTypeOf<Todo[] | undefined>()

// A placeholder that doesn't fit is an error, not a wider data type.
injectQuery(() => ({
  queryKey: ['todo', 1],
  queryFn: () => http.get<Todo>('/api/todos/1'),
  // @ts-expect-error -- a placeholder missing fields
  placeholderData: { id: 1 },
}))

// So is a placeholder function returning a narrower type.
declare const rows: Array<{ id: number; title: string }>

injectQuery(() => ({
  queryKey: ['todo', 1],
  queryFn: () => http.get<Todo>('/api/todos/1'),
  // @ts-expect-error -- a list row has fewer fields than the todo
  placeholderData: () => rows.find((row) => row.id === 1),
}))

// A placeholder that can be null is an error: null would show as the data.
declare const cached: Todo[] | null

injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- null isn't the data type
  placeholderData: cached,
}))

// So is a placeholder function returning null: undefined means none.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- return undefined for no placeholder
  placeholderData: () => null,
}))

// An inline placeholder with a literal-typed field fits with satisfies.
const ticket = injectQuery(() => ({
  queryKey: ['ticket', 1],
  queryFn: () => http.get<Ticket>('/api/tickets/1'),
  placeholderData: { id: 1, status: 'open' } satisfies Ticket,
}))

expectTypeOf(ticket.data()).toEqualTypeOf<Ticket | undefined>()

// structuralSharing

// A generic merge function keeps the data type of queryFn...
declare function shareEqual<T>(oldData: T | undefined, newData: T): T

const shared = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  structuralSharing: shareEqual,
}))

expectTypeOf(shared.data()).toEqualTypeOf<Todo[] | undefined>()

// ...and fits withDefaultOptions too.
withDefaultOptions({ queries: { structuralSharing: shareEqual } })

// An inline merge function gets both data with the data type.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  structuralSharing: (oldData, newData) => {
    expectTypeOf(oldData).toEqualTypeOf<Todo[] | undefined>()
    expectTypeOf(newData).toEqualTypeOf<Todo[]>()

    return newData
  },
}))

// One that returns something other than the data is an error.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- returns a number, not the data
  structuralSharing: (_oldData: Todo[] | undefined, newData: Todo[]) =>
    newData.length,
}))

// So is one that may return undefined: the query would hold no data.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- may return undefined
  structuralSharing: (oldData, newData) => (newData.length ? newData : oldData),
}))

// One for another data type is an error at the option, not at queryFn.
const mistyped = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- merges strings, not todos
  structuralSharing: (_oldData: string | undefined, newData: string) => newData,
}))

// The data type stays queryFn's. A call with an error takes the type of
// injectQuery's first signature, the one for a seed that's always there, so
// the check leaves undefined out.
expectTypeOf(mistyped.data()).exclude<undefined>().toEqualTypeOf<Todo[]>()

// select

// It gets the data of queryFn, and data() has the type of what it gives. So
// has the data that refetch() resolves with.
const openCount = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos) => {
    expectTypeOf(todos).toEqualTypeOf<Todo[]>()

    return todos.filter((todo) => !todo.done).length
  },
}))

expectTypeOf(openCount.data()).toEqualTypeOf<number | undefined>()
expectTypeOf(openCount.refetch).returns.resolves.toEqualTypeOf<{
  data: number | undefined
  error: Error | null
}>()

// With a seed that's always there, data() has no undefined in its type, unless
// select gives it.
const seededCount = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
  select: (todos) => todos.length,
}))

expectTypeOf(seededCount.data()).toEqualTypeOf<number>()

const seededTodo = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
  select: (todos) => todos.find((todo) => todo.id === id),
}))

expectTypeOf(seededTodo.data()).toEqualTypeOf<Todo | undefined>()

// A field that it adds to the data is in the type of data(), with a seed and
// without one.
const numbered = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos) =>
    todos.map((todo, index) => ({ ...todo, number: index + 1 })),
}))
const seededNumbered = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
  select: (todos) =>
    todos.map((todo, index) => ({ ...todo, number: index + 1 })),
}))

expectTypeOf(numbered.data()?.[0].number).toEqualTypeOf<number | undefined>()
expectTypeOf(seededNumbered.data()[0].number).toEqualTypeOf<number>()

// One written apart fits too, also beside a queryFn that reads its context
// and another option's inline function.
const countOpen = (todos: Todo[]) => todos.filter((todo) => !todo.done).length
const counted = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: ({ signal }) =>
    fetch('/api/todos', { signal }).then(
      (response) => response.json() as Promise<Todo[]>,
    ),
  select: countOpen,
  enabled: ({ state }) => state.status !== 'error',
}))

expectTypeOf(counted.data()).toEqualTypeOf<number | undefined>()

// The other options go by the query's data, not by what select gives.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos) => todos.length,
  placeholderData: savedTodos,
  structuralSharing: (oldData, newData) => {
    expectTypeOf(oldData).toEqualTypeOf<Todo[] | undefined>()
    expectTypeOf(newData).toEqualTypeOf<Todo[]>()

    return newData
  },
  refetchInterval: ({ state }) => {
    expectTypeOf(state.data).toEqualTypeOf<Todo[] | undefined>()

    return state.data?.length ? false : 5_000
  },
}))
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos: Todo[]) => todos.length,
  // @ts-expect-error -- a placeholder is todos, not a count
  placeholderData: 0,
}))

// One written for other data is an error at the option, not at queryFn.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- gets todos, not a ticket
  select: (ticket: Ticket) => ticket.status,
}))

// The third type argument is the type of what select gives.
const typedCount = injectQuery<Todo[], HttpErrorResponse, number>(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos) => todos.length,
}))

expectTypeOf(typedCount.data()).toEqualTypeOf<number | undefined>()
expectTypeOf(typedCount.error()).toEqualTypeOf<HttpErrorResponse | null>()

// A result declared with a type that the query doesn't give is an error, with
// a select or without.
showAny(
  // @ts-expect-error -- queryFn gives tickets
  injectQuery(() => ({
    queryKey: ['tickets'],
    queryFn: () => http.get<Ticket[]>('/api/tickets'),
  })),
)
showSaved(
  // @ts-expect-error -- queryFn gives tickets
  injectQuery(() => ({
    queryKey: ['tickets'],
    queryFn: () => http.get<Ticket[]>('/api/tickets'),
    initialData: [],
  })),
)
showAny(
  // @ts-expect-error -- select gives a number
  injectQuery(() => ({ ...todosQuery, select: countOpen })),
)

// queryFn's context

// The query function gets the key with the type queryKey has, and a signal,
// and the data type still comes from what it returns.
const todo = injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey, signal }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>()

    return http.get<Todo>(`/api/todos/${queryKey[1]}`)
  },
}))

expectTypeOf(todo.data()).toEqualTypeOf<Todo | undefined>()

// With the generics written out, the key is any key.
injectQuery<Todo>(() => ({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<QueryKey>()

    return http.get<Todo>(`/api/todos/${id}`)
  },
}))

// staleTime

// It takes a number of ms or 'static'...
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  staleTime: 'static',
}))

// ...or a function of the query: its key with the type queryKey has, and its
// state, read-only, with the data and error types.
injectQuery(() => ({
  queryKey: ['ticket', id] as const,
  queryFn: ({ queryKey }) => http.get<Ticket>(`/api/tickets/${queryKey[1]}`),
  staleTime: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Ticket, Error, readonly ['ticket', number]>
    >()
    // @ts-expect-error -- read-only
    query.state.status = 'error'

    // A ticket that's done won't change any more.
    return query.state.data?.status === 'done' ? 'static' : 10_000
  },
}))

// It's a number of ms or 'static', and so is what a function gives: nothing
// else.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- a number or 'static'
  staleTime: 'forever',
}))
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- a number or 'static'
  staleTime: () => false,
}))

// withDefaultOptions takes both, a function getting any query, with any key...
withDefaultOptions({ queries: { staleTime: 'static' } })
withDefaultOptions({
  queries: {
    staleTime: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, Error, QueryKey>
      >()

      // Countries don't change while the app runs.
      return query.queryKey[0] === 'countries' ? 'static' : 30_000
    },
  },
})

// ...so one written for a query's own error type doesn't fit there.
const staticUnlessUnavailable = (
  query: QuerySnapshot<unknown, HttpErrorResponse>,
) => (query.state.error?.status === 503 ? 0 : 'static')

injectQuery<Todo, HttpErrorResponse>(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  staleTime: staticUnlessUnavailable,
}))
withDefaultOptions({
  queries: {
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    staleTime: staticUnlessUnavailable,
  },
})

// refetchInterval

// A function gets the query's state, with the data and error types. It's
// read-only, like the state getQueryState() reads: the same object.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchInterval: ({ state }) => {
    expectTypeOf(state).toEqualTypeOf<Readonly<QueryState<Todo[], Error>>>()
    // @ts-expect-error -- read-only
    state.status = 'error'

    return state.fetchFailureCount > 2 ? false : 5_000
  },
}))

// A function written for a state that isn't read-only fits too.
const pollUntilFailed = ({ state }: { state: QueryState<Todo[]> }) =>
  state.fetchFailureCount > 0 ? false : 5_000

injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchInterval: pollUntilFailed,
}))

// It gets the whole query, like enabled's function: its key too, with the
// type queryKey has, as queryFn gets it.
injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchInterval: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()

    return query.state.data?.done ? false : 5_000
  },
}))

// It gives a number of ms or false, nothing else.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- a number, false or undefined
  refetchInterval: () => true,
}))

// refetchOnMount and retryOnMount

// Both take a value...
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchOnMount: 'always',
  retryOnMount: false,
}))

// ...or a function of the query's state, with the data and error types,
// read-only like refetchInterval's.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchOnMount: ({ state }) => {
    expectTypeOf(state).toEqualTypeOf<Readonly<QueryState<Todo[], Error>>>()
    // @ts-expect-error -- read-only
    state.status = 'error'

    return state.data?.length === 0 ? 'always' : true
  },
  retryOnMount: ({ state }) => {
    expectTypeOf(state).toEqualTypeOf<Readonly<QueryState<Todo[], Error>>>()

    return state.errorUpdateCount < 3
  },
}))

// Both get the whole query too, its key with the type queryKey has.
injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchOnMount: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()

    return !query.state.data?.done
  },
  retryOnMount: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()

    return query.queryKey[1] > 0
  },
}))

// 'always' is refetchOnMount's alone, and a function gives only what the
// value can be.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- a boolean or a function only
  retryOnMount: 'always',
}))
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- true, false or 'always'
  refetchOnMount: () => 'never',
}))

// RetryOnMountValue, deprecated, is the type retryOnMount has now.
expectTypeOf<RetryOnMountValue<Todo, Error>>().toEqualTypeOf<
  QueryBooleanOption<Todo, Error>
>()

// withDefaultOptions takes both, a function getting any query's state...
withDefaultOptions({
  queries: {
    refetchOnMount: ({ state }) => {
      expectTypeOf(state).toEqualTypeOf<Readonly<QueryState<unknown, Error>>>()

      return state.status !== 'error'
    },
    retryOnMount: false,
  },
})

// ...so one written for a query's own error type doesn't fit there.
const retryUnlessMissing = ({
  state,
}: {
  state: QueryState<unknown, HttpErrorResponse>
}) => state.error?.status !== 404

injectQuery<Todo, HttpErrorResponse>(() => ({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  retryOnMount: retryUnlessMissing,
}))
// @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
withDefaultOptions({ queries: { retryOnMount: retryUnlessMissing } })

// The same goes for one that takes the whole query.
const unlessMissing = (query: QuerySnapshot<unknown, HttpErrorResponse>) =>
  query.state.error?.status !== 404

withDefaultOptions({
  queries: {
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    refetchOnMount: unlessMissing,
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    retryOnMount: unlessMissing,
  },
})

// A default function gets any query, with any key: a default can treat some
// keys differently.
withDefaultOptions({
  queries: {
    refetchOnMount: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, Error, QueryKey>
      >()

      // Settings don't change while the app runs.
      return query.queryKey[0] !== 'settings'
    },
    retryOnMount: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, Error, QueryKey>
      >()

      return query.state.errorUpdateCount < 3
    },
  },
})

// refetchOnWindowFocus and refetchOnReconnect

// Both take a value, or a function of the query like refetchOnMount's: its
// key with the type queryKey has, and its state, read-only, with the data and
// error types.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: false,
}))
injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchOnWindowFocus: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()
    // @ts-expect-error -- read-only
    query.state.status = 'error'

    return query.state.status !== 'error'
  },
  refetchOnReconnect: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()

    return query.state.data?.done ? false : 'always'
  },
}))

// withDefaultOptions takes both, a function getting any query, such as one
// that leaves every failure on screen until the user retries...
withDefaultOptions({
  queries: {
    refetchOnWindowFocus: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, Error, QueryKey>
      >()

      return query.state.status !== 'error'
    },
    refetchOnReconnect: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, Error, QueryKey>
      >()

      return query.state.status !== 'error'
    },
  },
})

// ...so one written for a query's own error type doesn't fit there.
withDefaultOptions({
  queries: {
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    refetchOnWindowFocus: unlessMissing,
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    refetchOnReconnect: unlessMissing,
  },
})

// enabled

// A function gets the query: its key with the type queryKey has, as queryFn
// gets it, and its state with the data and error types, read-only like the
// state refetchInterval's function gets.
injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: (query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<Todo, Error, readonly ['todo', number]>
    >()
    // @ts-expect-error -- read-only
    query.state.status = 'error'

    return query.state.status !== 'error'
  },
}))

// It gives a boolean, nothing else.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  // @ts-expect-error -- not a boolean
  enabled: () => 'yes',
}))

// A function that reads only the state fits, and so does one written for a
// state that isn't read-only.
const unlessFailed = ({ state }: { state: QueryState<Todo[]> }) =>
  state.status !== 'error'

injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  enabled: unlessFailed,
}))

// The data and key types

// A function written for any query leaves the data type to queryFn...
const staticUnlessAnyFailed = ({ state }: { state: QueryState<unknown> }) =>
  state.status === 'error' ? 0 : 'static'
const pollUnlessAnyFailed = ({ state }: { state: QueryState<unknown> }) =>
  state.status === 'error' ? false : 5_000
const unlessAnyFailed = ({ state }: { state: QueryState<unknown> }) =>
  state.status !== 'error'

const withHelpers = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  staleTime: staticUnlessAnyFailed,
  refetchInterval: pollUnlessAnyFailed,
  refetchOnMount: unlessAnyFailed,
  refetchOnWindowFocus: unlessAnyFailed,
  refetchOnReconnect: unlessAnyFailed,
  retryOnMount: unlessAnyFailed,
  enabled: unlessAnyFailed,
}))

expectTypeOf(withHelpers.data()).toEqualTypeOf<Todo[] | undefined>()

// ...and one typed with these types leaves the key type to queryKey.
const staleTodo: StaleTimeValue<Todo, Error> = ({ state }) =>
  state.data?.done ? 'static' : 0
const pollTodo: RefetchIntervalValue<Todo, Error> = ({ state }) =>
  state.data?.done ? false : 5_000
const refetchTodo: RefetchOnValue<Todo, Error> = ({ state }) =>
  !state.data?.done
const retryTodo: QueryBooleanOption<Todo, Error> = ({ state }) =>
  state.errorUpdateCount < 3
const keepTodo: PlaceholderDataFunction<Todo, Error> = (
  previousData,
  previousQuery,
) => (previousQuery?.state.error ? undefined : previousData)

injectQuery(() => ({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()

    return http.get<Todo>(`/api/todos/${queryKey[1]}`)
  },
  placeholderData: keepTodo,
  staleTime: staleTodo,
  refetchInterval: pollTodo,
  refetchOnMount: refetchTodo,
  refetchOnWindowFocus: refetchTodo,
  refetchOnReconnect: refetchTodo,
  retryOnMount: retryTodo,
  enabled: retryTodo,
}))

// isSuccess() and isError()

// Inside a check, the value that its status is about has no undefined or null
// in its type: data() inside isSuccess(), error() inside isError().
if (todos.isSuccess()) {
  expectTypeOf(todos.data()).toEqualTypeOf<Todo[]>()
}

if (todos.isError()) {
  expectTypeOf(todos.error()).toEqualTypeOf<Error>()
}

// The same for what select gives, and with the error type written out.
if (typedCount.isSuccess()) {
  expectTypeOf(typedCount.data()).toEqualTypeOf<number>()
} else if (typedCount.isError()) {
  expectTypeOf(typedCount.error()).toEqualTypeOf<HttpErrorResponse>()
}

// And for a seeded query, whose data() has no undefined anywhere.
if (seeded.isError()) {
  expectTypeOf(seeded.error()).toEqualTypeOf<Error>()
  expectTypeOf(seeded.data()).toEqualTypeOf<Todo[]>()
}

// The other values keep their types inside a check. The result is live, so a
// refetch that's awaited there may change them.
if (todos.isSuccess()) {
  expectTypeOf(todos.error()).toEqualTypeOf<Error | null>()
}

if (todos.isError()) {
  expectTypeOf(todos.data()).toEqualTypeOf<Todo[] | undefined>()
}

// The other checks are plain signals, which narrow nothing. Inside isPending()
// there's no data to read. And if isLoadingError() narrowed like isError()
// does, its else inside isError() would be never.
expectTypeOf(todos.isPending).toEqualTypeOf<Signal<boolean>>()
expectTypeOf(todos.isLoadingError).toEqualTypeOf<Signal<boolean>>()
expectTypeOf(todos.isRefetchError).toEqualTypeOf<Signal<boolean>>()

// A check is still a signal, so it goes where one of a boolean does.
expectTypeOf(todos.isSuccess).toExtend<Signal<boolean>>()
expectTypeOf(computed(todos.isSuccess)).toEqualTypeOf<Signal<boolean>>()

// A function that takes any query's result narrows it too, whatever the data
// type.
const textOf = <T>(
  query: QueryResult<T>,
  toText: (data: T) => string,
): string => {
  if (query.isSuccess()) return toText(query.data())
  if (query.isError()) return query.error().message

  return 'Loading…'
}

textOf(todos, (list) => `${list.length} todos`)

// And one that takes a part of a result.
const countOf = (
  query: Pick<QueryResult<Todo[]>, 'data' | 'isSuccess'>,
): number => (query.isSuccess() ? query.data().length : 0)

countOf(todos)

// Where a check has nothing to take away, the else still reads the result: for
// an error typed unknown, or when select may give undefined.
declare const unknownQuery: QueryResult<unknown, unknown>

if (unknownQuery.isError()) {
  expectTypeOf(unknownQuery.error()).toBeUnknown()
} else {
  expectTypeOf(unknownQuery.data()).toBeUnknown()
}

if (seededTodo.isSuccess()) {
  expectTypeOf(seededTodo.data()).toEqualTypeOf<Todo | undefined>()
} else {
  expectTypeOf(seededTodo.error()).toEqualTypeOf<Error | null>()
}

// A class that keeps a check in a field of its own keeps the types of its other
// fields inside it, also of those that are named like a signal of the result.
export class TodosPage {
  readonly failed = todos.isError
  error: string | null = null
  // eslint-disable-next-line no-restricted-syntax
  private status = 'draft'

  report(): void {
    if (!this.failed()) return

    expectTypeOf(this.status).toEqualTypeOf<string>()
    this.status = 'failed'
    this.error = "Couldn't load the todos"
  }
}

// So does an object with a plain field.
const banner = { failed: todos.isError, error: '' }

if (banner.failed()) banner.error = "Couldn't load the todos"

// The result is one object type, not a union by status. So a type can extend
// it, and a function can give it back with a signal of its own.
interface TodosView extends QueryResult<Todo[]> {
  title: string
}

const openOnly = (query: QueryResult<Todo[]>): QueryResult<Todo[]> => ({
  ...query,
  data: computed(() => query.data()?.filter((todo) => !todo.done)),
})

expectTypeOf<TodosView>().toExtend<QueryResult<Todo[]>>()
expectTypeOf(openOnly(todos).data()).toEqualTypeOf<Todo[] | undefined>()
