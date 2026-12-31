// Type tests for queryOptions: compiled by `pnpm test:types`, never run.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import { of } from 'rxjs'
import {
  injectQueries,
  injectQuery,
  keepPreviousData,
  queryOptions,
  type DataTag,
  type DefinedInitialDataOptions,
  type QueryBooleanOption,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
  type QueryOptions,
  type QueryState,
  type RefetchIntervalValue,
  type RefetchOnValue,
  type StaleTimeValue,
} from 'ngx-signal-query'

type Todo = { id: number; title: string; done: boolean }

declare const http: HttpClient
declare const id: number

// A definition with keepPreviousData keeps the data type of queryFn.
const page = queryOptions({
  queryKey: ['todos', 2],
  queryFn: () => http.get<Todo[]>('/api/todos?page=2'),
  placeholderData: keepPreviousData,
})
const todos = injectQuery(() => page)

expectTypeOf(todos.data()).toEqualTypeOf<Todo[] | undefined>()

// How long the query stays in the cache, and polling while the page is hidden.
queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  gcTime: 60_000,
  refetchIntervalInBackground: true,
})

// queryFn's context

// The query function gets the key with the type queryKey has, and a signal.
queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey, signal }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>()

    return http.get<Todo>(`/api/todos/${queryKey[1]}`)
  },
})

// Without `as const`, a key written inline is an array of its elements.
queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<Array<string | number>>()

    return http.get<Todo>(`/api/todos/${queryKey[1]}`)
  },
})

// With the generics written out, the key is any key.
queryOptions<Todo>({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<QueryKey>()

    return http.get<Todo>(`/api/todos/${id}`)
  },
})

// A query function that takes no context fits as before, but calling a
// definition's query function takes one, as the query passes it.
const list = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
})

// @ts-expect-error -- no context
list.queryFn()
list.queryFn({ queryKey: list.queryKey, signal: new AbortController().signal })
// A key written out fits as well, as a test might pass one.
list.queryFn({ queryKey: ['todos'], signal: new AbortController().signal })

// So does a definition written out, as a test's stub of one: Jasmine's
// `and.returnValue()` takes the type that the stubbed method returns.
declare function returnValue(stub: typeof list): void

returnValue({ queryKey: ['todos'], queryFn: () => of([]) })

// A function with a parameter of its own is an error: it would get the
// context as that parameter.
declare function getTodos(params?: { page?: number }): Promise<Todo[]>

// @ts-expect-error -- the context isn't its params
queryOptions({ queryKey: ['todos'], queryFn: getTodos })

// A definition with a typed key fits where any key is expected, such as a
// helper typed with QueryOptions.
const detail = queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey: [, todoId] }) => http.get<Todo>(`/api/todos/${todoId}`),
})
const withStaleTime = <TData>(
  options: QueryOptions<TData>,
): QueryOptions<TData> => ({ ...options, staleTime: 60_000 })
const fresh = injectQuery(() => withStaleTime(detail))

expectTypeOf(fresh.data()).toEqualTypeOf<Todo | undefined>()

// So does one whose placeholder function reads the previous query's key,
// which has the key type of the definition.
const todosPage = (status: 'open' | 'done', page: number) =>
  queryOptions({
    queryKey: ['todos', status, page] as const,
    queryFn: () => http.get<Todo[]>(`/api/todos?status=${status}&page=${page}`),
    placeholderData: (previousData, previousQuery) => {
      expectTypeOf(previousQuery?.queryKey).toEqualTypeOf<
        readonly ['todos', 'open' | 'done', number] | undefined
      >()

      return previousQuery?.queryKey[1] === status ? previousData : undefined
    },
  })
const openPage = injectQuery(() => withStaleTime(todosPage('open', 2)))

expectTypeOf(openPage.data()).toEqualTypeOf<Todo[] | undefined>()

// A definition's placeholder function can be called with the data alone, as
// a test might.
const { placeholderData } = todosPage('open', 2)

if (typeof placeholderData === 'function') placeholderData(undefined)

// The definition keeps the type of its key, which carries the data type.
expectTypeOf(detail.queryKey).toEqualTypeOf<
  DataTag<readonly ['todo', number], Todo>
>()

// A query function typed for one key fits that key, and not another.
const fetchTodo: QueryFunction<Todo, readonly ['todo', number]> = ({
  queryKey: [, todoId],
  signal,
}) =>
  fetch(`/api/todos/${todoId}`, { signal }).then(
    (response) => response.json() as Promise<Todo>,
  )

queryOptions({ queryKey: ['todo', id] as const, queryFn: fetchTodo })
// @ts-expect-error -- written for a todo's key
queryOptions({ queryKey: ['user', 'ann'] as const, queryFn: fetchTodo })

// select

// It gets the data that queryFn gives, and gives the third type argument.
expectTypeOf<QueryOptions<Todo[], Error, number>['select']>().toEqualTypeOf<
  ((data: Todo[]) => number) | undefined
>()

// A definition with a select gives its queries what select gives, and its key
// still carries the data that the cache holds.
declare const client: QueryClient

const openCount = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (todos) => {
    expectTypeOf(todos).toEqualTypeOf<Todo[]>()

    return todos.filter((todo) => !todo.done).length
  },
})

expectTypeOf(openCount).toEqualTypeOf<
  QueryOptions<Todo[], Error, number, DataTag<string[], Todo[]>>
>()
expectTypeOf(injectQuery(() => openCount).data()).toEqualTypeOf<
  number | undefined
>()
expectTypeOf(client.getQueryData(openCount.queryKey)).toEqualTypeOf<
  Todo[] | undefined
>()

// One made of another definition takes a select too: inline, or written apart,
// such as a generic one that fits any list.
const byId =
  (itemId: number) =>
  <TItem extends { id: number }>(items: TItem[]) =>
    items.find((item) => item.id === itemId)
const titles = queryOptions({
  ...list,
  select: (todos) => todos.map((todo) => todo.title),
})
const fromList = queryOptions({ ...list, select: byId(id) })

// One made in place by a helper takes its types from the definition's data.
const pluck =
  <TItem, TField extends keyof TItem>(field: TField) =>
  (items: TItem[]) =>
    items.map((item) => item[field])
const plucked = queryOptions({ ...list, select: pluck('title') })

expectTypeOf(injectQuery(() => titles).data()).toEqualTypeOf<
  string[] | undefined
>()
expectTypeOf(injectQuery(() => fromList).data()).toEqualTypeOf<
  Todo | undefined
>()
expectTypeOf(injectQuery(() => plucked).data()).toEqualTypeOf<
  string[] | undefined
>()
expectTypeOf(client.getQueryData(fromList.queryKey)).toEqualTypeOf<
  Todo[] | undefined
>()

// A field that select adds to the data is in the type of data().
const numbered = queryOptions({
  ...list,
  select: (todos) =>
    todos.map((todo, index) => ({ ...todo, number: index + 1 })),
})

expectTypeOf(injectQuery(() => numbered).data()?.[0].number).toEqualTypeOf<
  number | undefined
>()

// So does one whose queryFn reads its context, with a select typed apart
// beside another option's inline function.
const countOpen = (todos: Todo[]) => todos.filter((todo) => !todo.done).length
const counted = queryOptions({
  queryKey: ['todos', 'list'] as const,
  queryFn: ({ queryKey }) => http.get<Todo[]>(`/api/${queryKey.join('/')}`),
  select: countOpen,
  enabled: ({ state }) => state.status !== 'error',
})

expectTypeOf(injectQuery(() => counted).data()).toEqualTypeOf<
  number | undefined
>()

// A select changed for one component replaces the definition's, and one set to
// undefined leaves the query's data.
expectTypeOf(
  injectQuery(() => ({
    ...openCount,
    select: (todos: Todo[]) => todos.at(0)?.title,
  })).data(),
).toEqualTypeOf<string | undefined>()
expectTypeOf(
  injectQuery(() => ({ ...openCount, select: undefined })).data(),
).toEqualTypeOf<Todo[] | undefined>()

// A method with its return type written out names what select gives third.
const countQuery = (): QueryOptions<
  Todo[],
  Error,
  number,
  DataTag<QueryKey, Todo[]>
> => openCount

expectTypeOf(injectQuery(() => countQuery()).data()).toEqualTypeOf<
  number | undefined
>()

// initialData

// A definition whose seed is always there says so in its type, and the query
// made of it has data from its first read.
declare const savedTodos: Todo[]

const seededList = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
})

expectTypeOf(seededList).toEqualTypeOf<
  DefinedInitialDataOptions<Todo[], Error, Todo[], DataTag<string[], Todo[]>>
>()
expectTypeOf(injectQuery(() => seededList).data()).toEqualTypeOf<Todo[]>()

// With a select, the seed stays, and data() always has what select gives. The
// key still carries the query's data.
const seededCount = queryOptions({ ...seededList, select: countOpen })
const seededNumbered = queryOptions({
  ...seededList,
  select: (todos) =>
    todos.map((todo, index) => ({ ...todo, number: index + 1 })),
})

expectTypeOf(injectQuery(() => seededCount).data()).toEqualTypeOf<number>()
expectTypeOf(client.getQueryData(seededCount.queryKey)).toEqualTypeOf<
  Todo[] | undefined
>()
expectTypeOf(
  injectQuery(() => seededNumbered).data()[0].number,
).toEqualTypeOf<number>()

// It keeps an error type written out, and so does the query made of it.
const seededWithError = queryOptions<Todo[], HttpErrorResponse>({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: savedTodos,
})

expectTypeOf(
  injectQuery(() => seededWithError).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// Spread with other options, it keeps the seed, unless they set initialData
// to undefined.
expectTypeOf(
  injectQuery(() => ({ ...seededList, staleTime: 60_000 })).data(),
).toEqualTypeOf<Todo[]>()
expectTypeOf(
  injectQuery(() => ({ ...seededList, initialData: undefined })).data(),
).toEqualTypeOf<Todo[] | undefined>()

// Either of two definitions, one of them without a seed, may have no data.
declare const showSaved: boolean

expectTypeOf(
  injectQuery(() => (showSaved ? seededList : list)).data(),
).toEqualTypeOf<Todo[] | undefined>()

// A seed that may be undefined leaves the data type as queryFn gives it: a
// merge function gets a todo, not one that may be undefined, and the query
// made of the definition may have no data.
declare const cachedTodos: Todo[] | undefined

const seededFromList = queryOptions({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  initialData: () => cachedTodos?.find((todo) => todo.id === id),
  structuralSharing: (_oldData, newData) => {
    expectTypeOf(newData).toEqualTypeOf<Todo>()

    return newData
  },
})

expectTypeOf(injectQuery(() => seededFromList).data()).toEqualTypeOf<
  Todo | undefined
>()

// The same for a value that may be undefined.
queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  structuralSharing: (_oldData, newData) => {
    expectTypeOf(newData).toEqualTypeOf<Todo[]>()

    return newData
  },
})

// A method with its return type written out keeps the seed with
// DefinedInitialDataOptions; with QueryOptions, data() may be undefined.
const savedList = (): DefinedInitialDataOptions<
  Todo[],
  Error,
  Todo[],
  DataTag<QueryKey, Todo[]>
> => seededList
const anyList = (): QueryOptions<
  Todo[],
  Error,
  Todo[],
  DataTag<QueryKey, Todo[]>
> => seededList

expectTypeOf(injectQuery(() => savedList()).data()).toEqualTypeOf<Todo[]>()
expectTypeOf(injectQuery(() => anyList()).data()).toEqualTypeOf<
  Todo[] | undefined
>()

// It goes wherever a definition does. In a list of injectQueries, its result
// has data from the start too.
expectTypeOf(client.query(seededList)).resolves.toEqualTypeOf<Todo[]>()

const both = injectQueries(() => ({ queries: [seededList, list] }))

expectTypeOf(both()[0].data()).toEqualTypeOf<Todo[]>()
expectTypeOf(both()[1].data()).toEqualTypeOf<Todo[] | undefined>()

// refetchOnMount and retryOnMount

// A definition's functions get the state of its data, and injectQuery still
// takes the definition.
const todoList = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  refetchOnMount: ({ state }) => {
    expectTypeOf(state.data).toEqualTypeOf<Todo[] | undefined>()

    // A list where everything is done doesn't change any more.
    return !state.data?.every((todo) => todo.done)
  },
})

expectTypeOf(injectQuery(() => todoList).data()).toEqualTypeOf<
  Todo[] | undefined
>()

// The functions of staleTime, refetchInterval, refetchOnMount,
// refetchOnWindowFocus, refetchOnReconnect and retryOnMount get the query with
// the definition's key type, like enabled's.
const polledTodo = queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  staleTime: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

    return state.data?.done ? 'static' : 30_000
  },
  refetchInterval: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

    return state.data?.done ? false : 5_000
  },
  refetchOnMount: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()

    return true
  },
  refetchOnWindowFocus: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()

    return true
  },
  refetchOnReconnect: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()

    return true
  },
  retryOnMount: ({ queryKey }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()

    return true
  },
})

expectTypeOf(injectQuery(() => polledTodo).data()).toEqualTypeOf<
  Todo | undefined
>()

// enabled

// A definition's function gets the query with the definition's key and data
// types, and injectQuery still takes the definition.
const todoById = queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

    return state.status !== 'error'
  },
})

expectTypeOf(injectQuery(() => todoById).data()).toEqualTypeOf<
  Todo | undefined
>()

// Option functions typed with the data

// A definition whose query function reads its context takes an option's
// function typed with the data alone, and keeps the data type of queryFn. Each
// option on its own: a typed function of one option gives TypeScript the data
// type early, and the others would pass with it.
const unlessFailed: QueryBooleanOption<Todo> = ({ state }) =>
  state.status !== 'error'
const staticOnceDone: StaleTimeValue<Todo> = ({ state }) =>
  state.data?.done ? 'static' : 0
const pollUntilDone: RefetchIntervalValue<Todo> = ({ state }) =>
  state.data?.done ? false : 5_000
const refetchUntilDone: RefetchOnValue<Todo> = ({ state }) => !state.data?.done

const todoWithEnabled = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: unlessFailed,
})
const todoWithRetryOnMount = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  retryOnMount: unlessFailed,
})
const todoWithStaleTime = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  staleTime: staticOnceDone,
})
const todoWithRefetchInterval = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchInterval: pollUntilDone,
})
const todoWithRefetchOnMount = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchOnMount: refetchUntilDone,
})
const todoWithRefetchOnWindowFocus = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchOnWindowFocus: refetchUntilDone,
})
const todoWithRefetchOnReconnect = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  refetchOnReconnect: refetchUntilDone,
})

expectTypeOf(client.query(todoWithEnabled)).resolves.toEqualTypeOf<Todo>()
expectTypeOf(injectQuery(() => todoWithEnabled).data()).toEqualTypeOf<
  Todo | undefined
>()
expectTypeOf(client.query(todoWithRetryOnMount)).resolves.toEqualTypeOf<Todo>()
expectTypeOf(client.query(todoWithStaleTime)).resolves.toEqualTypeOf<Todo>()
expectTypeOf(
  client.query(todoWithRefetchInterval),
).resolves.toEqualTypeOf<Todo>()
expectTypeOf(
  client.query(todoWithRefetchOnMount),
).resolves.toEqualTypeOf<Todo>()
expectTypeOf(
  client.query(todoWithRefetchOnWindowFocus),
).resolves.toEqualTypeOf<Todo>()
expectTypeOf(
  client.query(todoWithRefetchOnReconnect),
).resolves.toEqualTypeOf<Todo>()

// An `as const` key keeps its type beside such a function, typed with any key.
const keyedTodo = queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: unlessFailed,
})

expectTypeOf(keyedTodo.queryKey).toEqualTypeOf<
  DataTag<readonly ['todo', number], Todo>
>()

// Such a definition still fits a call with a wider key.
declare const anyKey: QueryKey

expectTypeOf(
  client.query({ ...keyedTodo, queryKey: anyKey }),
).resolves.toEqualTypeOf<Todo>()

// The error type stays the one that the other options give, such as retry.
const retriedTodo404 = queryOptions({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  retry: (failureCount, error: HttpErrorResponse) =>
    error.status !== 404 && failureCount < 3,
  enabled: unlessFailed,
  staleTime: staticOnceDone,
  refetchInterval: pollUntilDone,
  refetchOnMount: refetchUntilDone,
})

expectTypeOf(
  injectQuery(() => retriedTodo404).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// A function written for any data leaves the data type to queryFn.
const unlessAnyFailed = ({ state }: { state: QueryState<unknown> }) =>
  state.status !== 'error'
const todoUnlessAnyFailed = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: unlessAnyFailed,
})

expectTypeOf(client.query(todoUnlessAnyFailed)).resolves.toEqualTypeOf<Todo>()

// Even beside one typed with the data.
const todoWithBoth = queryOptions({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: unlessFailed,
  refetchOnWindowFocus: unlessAnyFailed,
})

expectTypeOf(client.query(todoWithBoth)).resolves.toEqualTypeOf<Todo>()

// A query function that returns any keeps the data type any beside functions
// written for any data.
const freshOnceLoaded = ({ state }: { state: QueryState<unknown> }) =>
  state.data ? 60_000 : 0
const pollUntilLoaded = ({ state }: { state: QueryState<unknown> }) =>
  state.data ? false : 5_000
const anyTodo = queryOptions({
  queryKey: ['todo', id],
  queryFn: () => fetch(`/api/todos/${id}`).then((response) => response.json()),
  enabled: unlessAnyFailed,
  staleTime: freshOnceLoaded,
  refetchInterval: pollUntilLoaded,
})

expectTypeOf(injectQuery(() => anyTodo).data()).toBeAny()

// A function typed with other data is an error at the option, not at queryFn.
const unlessUserFailed: QueryBooleanOption<{ name: string }> = ({ state }) =>
  state.status !== 'error'

queryOptions({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  // @ts-expect-error -- typed with other data
  enabled: unlessUserFailed,
})

// An app's own function typed with QueryOptions takes a function typed with
// the data beside such a query function too.
const withRetry = <TData, TQueryKey extends QueryKey>(
  options: QueryOptions<TData, Error, TData, TQueryKey>,
): QueryOptions<TData, Error, TData, TQueryKey> => ({ ...options, retry: 1 })
const retriedTodo = withRetry({
  queryKey: ['todo', id],
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
  enabled: unlessFailed,
})

expectTypeOf(injectQuery(() => retriedTodo).data()).toEqualTypeOf<
  Todo | undefined
>()

// A function written before a queryFn that reads its context is typed before
// TypeScript has the data type from queryFn: its data is unknown, never any.
queryOptions({
  queryKey: ['todo', id],
  staleTime: ({ state }) => {
    expectTypeOf(state.data).not.toBeAny()

    return 0
  },
  queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
})
