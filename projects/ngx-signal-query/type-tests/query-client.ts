// Type tests for QueryClient: compiled by `pnpm test:types`, never run.
import type { HttpClient } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import {
  infiniteQueryOptions,
  keepPreviousData,
  mutationOptions,
  queryOptions,
  type DataTag,
  type DefaultedQueryOptions,
  type FetchDirection,
  type FetchMeta,
  type FetchStatus,
  type InfiniteData,
  type QueryBooleanOption,
  type QueryClient,
  type QueryKey,
  type QueryState,
  type QueryStatus,
} from 'ngx-signal-query'

type Todo = { id: number; title: string; done: boolean }
type TodoPage = { todos: Todo[]; nextCursor: number | null }
type ApiError = { status: number }
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'square'; side: number }

declare const http: HttpClient
declare const id: number
declare const client: QueryClient
declare function shareEqual<T>(oldData: T | undefined, newData: T): T
declare const newTodo: Todo
declare const saved: Todo
// What onMutate returns for a rollback: the list as it was, if it was cached.
declare const context: { previous: Todo[] | undefined } | undefined
declare const showList: boolean

// fetchQuery with a generic merge function keeps the data type of queryFn.
const todos = client.fetchQuery(
  ['todos'],
  () => http.get<Todo[]>('/api/todos'),
  { structuralSharing: shareEqual },
)

expectTypeOf(todos).resolves.toEqualTypeOf<Todo[]>()

// An inline merge function gets both data with the data type.
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  structuralSharing: (oldData, newData) => {
    expectTypeOf(oldData).toEqualTypeOf<Todo[] | undefined>()
    expectTypeOf(newData).toEqualTypeOf<Todo[]>()

    return newData
  },
})

// One that returns something other than the data is an error.
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  // @ts-expect-error -- returns a number, not the data
  structuralSharing: (_oldData: Todo[] | undefined, newData: Todo[]) =>
    newData.length,
})

// One for another data type is an error at the option, not at queryFn.
const mistyped = client.fetchQuery(
  ['todos'],
  () => http.get<Todo[]>('/api/todos'),
  {
    // @ts-expect-error -- merges strings, not todos
    structuralSharing: (_oldData: string | undefined, newData: string) =>
      newData,
  },
)

expectTypeOf(mistyped).resolves.toEqualTypeOf<Todo[]>()

// setQueryData

// An updater gets the data the key holds, undefined while it holds none, and
// may return undefined to leave the cache as it is: it updates only what's
// cached.
client.setQueryData<Todo[]>(['todos'], (todos) => {
  expectTypeOf(todos).toEqualTypeOf<Todo[] | undefined>()

  return todos?.map((todo) => (todo.id === saved.id ? saved : todo))
})
client.setQueryData<Todo[]>(['todos'], (todos) => todos && [...todos, newTodo])
client.setQueryData<Todo[]>(['todos'], () => undefined)

// So may a value: a rollback with nothing to put back writes nothing.
client.setQueryData<Todo[]>(['todos'], context?.previous)

// A default still writes, seeding a key that holds nothing.
client.setQueryData<Todo[]>(['todos'], (todos = []) => [...todos, newTodo])

// Data of another type is an error, from an updater or as a value.
// @ts-expect-error -- returns a number, not the data
client.setQueryData<Todo[]>(['todos'], (todos) => todos?.length)
// @ts-expect-error -- a todo isn't the list
client.setQueryData<Todo[]>(['todos'], saved)

// So is null: only undefined leaves the cache as it is.
// @ts-expect-error -- null isn't the data
client.setQueryData<Todo[]>(['todos'], (todos) => todos ?? null)
// @ts-expect-error -- null isn't the data
client.setQueryData<Todo[]>(['todos'], null)

// An updater returns the new data: one that changes the data in place and
// returns nothing is an error.
// @ts-expect-error -- returns nothing
client.setQueryData<Todo[]>(['todos'], (todos) => {
  todos?.push(newTodo)
})

// fetchQuery's context

// The query function gets the key with the type the key has, and a signal.
client.fetchQuery(['todo', id] as const, ({ queryKey, signal }) => {
  expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
  expectTypeOf(signal).toEqualTypeOf<AbortSignal>()

  return http.get<Todo>(`/api/todos/${queryKey[1]}`)
})

// A definition's key and query function go in together.
const todoQuery = queryOptions({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey: [, todoId] }) => http.get<Todo>(`/api/todos/${todoId}`),
})

expectTypeOf(
  client.fetchQuery(todoQuery.queryKey, todoQuery.queryFn),
).resolves.toEqualTypeOf<Todo>()

// query()

// A definition goes in as it is, the options that only a component uses
// included, and the promise has its data type.
const list = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  staleTime: 30_000,
  placeholderData: keepPreviousData,
})

expectTypeOf(client.query(list)).resolves.toEqualTypeOf<Todo[]>()

// So does one with an option changed for this call, such as its staleTime: a
// number or 'static'.
expectTypeOf(
  client.query({ ...list, staleTime: Infinity }),
).resolves.toEqualTypeOf<Todo[]>()
expectTypeOf(
  client.query({ ...list, staleTime: 'static' }),
).resolves.toEqualTypeOf<Todo[]>()

// Written in the call, its query function gets the key with the type the key
// has, and a signal.
client.query({
  queryKey: ['todo', id] as const,
  queryFn: ({ queryKey, signal }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todo', number]>()
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>()

    return http.get<Todo>(`/api/todos/${queryKey[1]}`)
  },
})

// Beside such a query function, an option's function typed with the data alone
// fits, and the promise has the data type of queryFn.
const unlessFailed: QueryBooleanOption<Todo> = ({ state }) =>
  state.status !== 'error'

expectTypeOf(
  client.query({
    queryKey: ['todo', id],
    queryFn: ({ queryKey }) => http.get<Todo>(`/api/todos/${queryKey[1]}`),
    enabled: unlessFailed,
  }),
).resolves.toEqualTypeOf<Todo>()

// retry and retryDelay get the error with the query's error type.
const detail = queryOptions<Todo, ApiError>({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
})

client.query({
  ...detail,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 2 && error.status !== 404
  },
  retryDelay: (_failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return 1_000
  },
})
client.query({
  ...detail,
  // @ts-expect-error -- a typo in the error's field
  retry: (_failureCount, error) => error.statsu !== 404,
})

// An infinite list's definition doesn't fit: query() fetches a plain query.
const pages = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})

// @ts-expect-error -- an infinite list's definition
client.query(pages)

// The generics can be written out.
expectTypeOf(
  client.query<Todo>({
    queryKey: ['todo', id],
    queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  }),
).resolves.toEqualTypeOf<Todo>()

// Written out, the generics leave the error type Error.
client.query<Todo>({
  queryKey: ['todo', id],
  queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  retry: (_failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<Error>()

    return true
  },
})

// initialData goes in with the rest of the options.
expectTypeOf(client.query({ ...list, initialData: [] })).resolves.toEqualTypeOf<
  Todo[]
>()

// A query function is needed.
// @ts-expect-error -- no queryFn
client.query({ queryKey: ['todos'] })

// cancelRefetch is fetchQuery's.
// @ts-expect-error -- not an option of query()
client.query({ ...list, cancelRefetch: true })

// select gets the query's data, and the promise has the type of what it gives:
// written in the call, or in a definition.
const openCount = queryOptions({
  ...list,
  select: (todos) => todos.filter((todo) => !todo.done).length,
})

expectTypeOf(
  client.query({
    ...list,
    select: (todos) => {
      expectTypeOf(todos).toEqualTypeOf<Todo[]>()

      return todos.length
    },
  }),
).resolves.toEqualTypeOf<number>()
expectTypeOf(client.query(openCount)).resolves.toEqualTypeOf<number>()

// A field that it adds to the data is in the type.
expectTypeOf(
  client.query({
    ...list,
    select: (todos) =>
      todos.map((todo, index) => ({ ...todo, number: index + 1 })),
  }),
).resolves.items.toHaveProperty('number')

// One written apart fits as well, such as a generic one that fits any list.
const byId =
  (itemId: number) =>
  <TItem extends { id: number }>(items: TItem[]) =>
    items.find((item) => item.id === itemId)

expectTypeOf(
  client.query({ ...list, select: byId(id) }),
).resolves.toEqualTypeOf<Todo | undefined>()

// A promise declared with a type that the query doesn't give is an error, with
// a select or without.
declare function showUser(user: Promise<{ name: string }>): void

showUser(
  // @ts-expect-error -- queryFn gives a todo
  client.query({
    queryKey: ['todo', id],
    queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  }),
)
// @ts-expect-error -- select gives a number
showUser(client.query({ ...list, select: (todos) => todos.length }))

// fetchQuery has no select: it resolves with what the query function gives,
// that of a definition with a select too.
expectTypeOf(
  client.fetchQuery(openCount.queryKey, openCount.queryFn),
).resolves.toEqualTypeOf<Todo[]>()
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  // @ts-expect-error -- not an option of fetchQuery()
  select: (todos: Todo[]) => todos.length,
})

// fetchQuery takes gcTime, as the client honours it, and only as a number.
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  gcTime: 60_000,
})
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  // @ts-expect-error -- not a number
  gcTime: '60000',
})

// It takes staleTime as a query does: a number of ms, 'static', or a function
// of the query, with the data type of queryFn and the key's type.
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  staleTime: 'static',
})
client.fetchQuery(
  ['todo', id] as const,
  () => http.get<Todo>(`/api/todos/${id}`),
  {
    staleTime: (query) => {
      expectTypeOf(query.queryKey).toEqualTypeOf<readonly ['todo', number]>()
      expectTypeOf(query.state.data).toEqualTypeOf<Todo | undefined>()
      expectTypeOf(query.state.error).toEqualTypeOf<Error | null>()

      return query.state.data?.done ? 'static' : 30_000
    },
  },
)
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  // @ts-expect-error -- a number or 'static'
  staleTime: 'forever',
})

// infiniteQuery()

// A list's definition goes in as it is, the options that only a component
// uses included, and the promise has the list's type.
const todoList = infiniteQueryOptions({
  queryKey: ['todos', 'list'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  placeholderData: keepPreviousData,
})

expectTypeOf(client.infiniteQuery(todoList)).resolves.toEqualTypeOf<
  InfiniteData<TodoPage, number>
>()

// So does one with pages, or with an option changed for this call.
expectTypeOf(
  client.infiniteQuery({ ...todoList, pages: 3 }),
).resolves.toEqualTypeOf<InfiniteData<TodoPage, number>>()
expectTypeOf(
  client.infiniteQuery({ ...todoList, staleTime: Infinity }),
).resolves.toEqualTypeOf<InfiniteData<TodoPage, number>>()

// Written in the call, its query function gets the key with the type the key
// has, a signal and the page's param.
client.infiniteQuery({
  queryKey: ['todos', id] as const,
  queryFn: ({ queryKey, signal, pageParam }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', number]>()
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
    expectTypeOf(pageParam).toEqualTypeOf<number>()

    return http.get<TodoPage>(`/api/todos?user=${queryKey[1]}&c=${pageParam}`)
  },
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})

// Beside such a query function, an option's function typed with the list's
// data fits, and the promise has the pages' type.
const unlessPagesFailed: QueryBooleanOption<InfiniteData<TodoPage, number>> = ({
  state,
}) => state.status !== 'error'

expectTypeOf(
  client.infiniteQuery({
    queryKey: ['todos', 'pages'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: unlessPagesFailed,
  }),
).resolves.toEqualTypeOf<InfiniteData<TodoPage, number>>()

// retry and retryDelay get the error with the list's error type.
const typedList = infiniteQueryOptions<TodoPage, ApiError, QueryKey, number>({
  queryKey: ['todos', 'list'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})

client.infiniteQuery({
  ...typedList,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 2 && error.status !== 404
  },
  retryDelay: (_failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return 1_000
  },
})

// The generics can be written out, the page type first.
expectTypeOf(
  client.infiniteQuery<TodoPage, Error, QueryKey, number>({
    queryKey: ['todos', 'list'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  }),
).resolves.toEqualTypeOf<InfiniteData<TodoPage, number>>()

// initialData is a list, not a page.
client.infiniteQuery({
  ...todoList,
  initialData: { pages: [{ todos: [], nextCursor: 20 }], pageParams: [0] },
})
client.infiniteQuery({
  ...todoList,
  // @ts-expect-error -- one page isn't the list
  initialData: { todos: [], nextCursor: null },
})

// A plain query's definition doesn't fit: it has no pages.
// @ts-expect-error -- a plain query's definition
client.infiniteQuery(list)

// getNextPageParam is needed: a stale list refetches the pages after the
// first with it.
// @ts-expect-error -- no getNextPageParam
client.infiniteQuery({
  queryKey: ['todos', 'list'],
  queryFn: ({ pageParam }: { pageParam: number }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
})

// pages is a number, and it's the call's, not an option of the definition.
// @ts-expect-error -- not a number
client.infiniteQuery({ ...todoList, pages: '3' })
infiniteQueryOptions({
  queryKey: ['todos', 'list'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  // @ts-expect-error -- not an option of a definition
  pages: 3,
})

// cancelRefetch is fetchQuery's.
// @ts-expect-error -- not an option of infiniteQuery()
client.infiniteQuery({ ...todoList, cancelRefetch: true })

// select gets the pages, and the promise has the type of what it gives:
// written in the call, or in a definition.
const titles = infiniteQueryOptions({
  ...todoList,
  select: ({ pages }) =>
    pages.flatMap((page) => page.todos.map((todo) => todo.title)),
})

expectTypeOf(
  client.infiniteQuery({
    ...todoList,
    select: (data) => {
      expectTypeOf(data).toEqualTypeOf<InfiniteData<TodoPage, number>>()

      return data.pages.length
    },
    pages: 3,
  }),
).resolves.toEqualTypeOf<number>()
expectTypeOf(client.infiniteQuery(titles)).resolves.toEqualTypeOf<string[]>()

// A field that it adds to the pages is in the type.
expectTypeOf(
  client.infiniteQuery({
    ...todoList,
    select: (data) => ({ ...data, count: data.pages.length }),
  }),
).resolves.toHaveProperty('count')

// A promise declared with a type that the list doesn't give is an error, with
// a select or without.
declare function showUserPages(
  pages: Promise<InfiniteData<{ users: string[] }, number>>,
): void

showUserPages(
  // @ts-expect-error -- the pages hold todos
  client.infiniteQuery({
    queryKey: ['todos', 'list'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  }),
)
showUserPages(
  // @ts-expect-error -- select gives a number
  client.infiniteQuery({ ...todoList, select: ({ pages }) => pages.length }),
)

// defaultQueryOptions()

// It fills in the defaults for any kind of query: the data type comes from
// the options, and so does what queryFn gives, the data itself or a page.
expectTypeOf(client.defaultQueryOptions(list)).toEqualTypeOf<
  DefaultedQueryOptions<Todo[], Error, Todo[]>
>()
expectTypeOf(client.defaultQueryOptions(todoList)).toEqualTypeOf<
  DefaultedQueryOptions<InfiniteData<TodoPage, number>, Error, TodoPage>
>()

// A definition with a select fits too, and its select is left out of the type:
// the defaults are about the query, which holds what queryFn gives.
expectTypeOf(client.defaultQueryOptions(openCount)).toEqualTypeOf<
  DefaultedQueryOptions<Todo[], Error, Todo[]>
>()

// Written in the call, the options take the data type from queryFn.
expectTypeOf(
  client.defaultQueryOptions({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
  }),
).toEqualTypeOf<DefaultedQueryOptions<Todo[], Error, Todo[]>>()

// A definition's key in getQueryData and setQueryData

// A definition's key carries its data type, so getQueryData and setQueryData
// take the type from it, with no generic to write.
expectTypeOf(client.getQueryData(todoQuery.queryKey)).toEqualTypeOf<
  Todo | undefined
>()
expectTypeOf(client.getQueryData(list.queryKey)).toEqualTypeOf<
  Todo[] | undefined
>()

// So does the key of a definition with its generics written out.
expectTypeOf(client.getQueryData(detail.queryKey)).toEqualTypeOf<
  Todo | undefined
>()

// An infinite list's key carries the list, with the type of its param.
expectTypeOf(client.getQueryData(todoList.queryKey)).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// An updater gets the data with that type.
client.setQueryData(todoQuery.queryKey, (todo) => {
  expectTypeOf(todo).toEqualTypeOf<Todo | undefined>()

  return todo && { ...todo, done: true }
})
client.setQueryData(todoList.queryKey, (data) => {
  expectTypeOf(data).toEqualTypeOf<InfiniteData<TodoPage, number> | undefined>()

  // The first page only, with its param.
  return (
    data && {
      pages: data.pages.slice(0, 1),
      pageParams: data.pageParams.slice(0, 1),
    }
  )
})

// Data of another type is an error, from an updater or as a value.
// @ts-expect-error -- not a whole todo
client.setQueryData(todoQuery.queryKey, () => ({ id }))
// @ts-expect-error -- not a whole todo
client.setQueryData(todoQuery.queryKey, { id })
// @ts-expect-error -- null isn't the data
client.setQueryData(list.queryKey, null)

// A rollback puts back what onMutate read, with its type.
mutationOptions({
  mutationFn: (title: string) => http.post<Todo>('/api/todos', { title }),
  onMutate: () => ({ previous: client.getQueryData(list.queryKey) }),
  onError: (_error, _title, context) => {
    expectTypeOf(context?.previous).toEqualTypeOf<Todo[] | undefined>()

    client.setQueryData(list.queryKey, context?.previous)
  },
})

// A generic written out is checked against what the key holds: one for other
// data is an error, rather than a type the cache doesn't hold.
// @ts-expect-error -- the key holds a todo, not a list
client.getQueryData<Todo[]>(todoQuery.queryKey)
// @ts-expect-error -- the key holds a todo, not a list
client.setQueryData<Todo[]>(todoQuery.queryKey, [])

// One that matches it is fine.
expectTypeOf(client.getQueryData<Todo>(todoQuery.queryKey)).toEqualTypeOf<
  Todo | undefined
>()

// A key picked from two definitions takes a generic that fits both.
expectTypeOf(
  client.getQueryData<Todo | Todo[]>(
    showList ? list.queryKey : todoQuery.queryKey,
  ),
).toEqualTypeOf<Todo | Todo[] | undefined>()

// A key written out carries no type: the generic gives it, as before, and
// without one the data is unknown.
expectTypeOf(client.getQueryData<Todo[]>(['todos'])).toEqualTypeOf<
  Todo[] | undefined
>()
expectTypeOf(client.getQueryData(['todos'])).toBeUnknown()

// A definition's key goes wherever a key does, such as into a filter.
client.invalidateQueries({ queryKey: todoQuery.queryKey })

// An updater narrows the data as it would any union.
const shape = queryOptions({
  queryKey: ['shape'],
  queryFn: () => http.get<Shape>('/api/shape'),
})

client.setQueryData(shape.queryKey, (current) => {
  if (!current || current.kind !== 'circle') return current

  return { ...current, radius: current.radius * 2 }
})

// An updater with its parameter typed for other data is an error.
// @ts-expect-error -- the key holds a todo, not a string
client.setQueryData(todoQuery.queryKey, (todo: string | undefined) => todo)

// For a key written out, the updater's parameter gives the data type, as a
// generic does.
// @ts-expect-error -- returns a number, not the list
client.setQueryData(['todos'], (todos: Todo[] | undefined) => todos?.length)

// getQueryState

// The state has the data type the key carries, as getQueryData's data does.
expectTypeOf(client.getQueryState(todoQuery.queryKey)).toEqualTypeOf<
  Readonly<QueryState<Todo, Error>> | undefined
>()
expectTypeOf(client.getQueryState(todoList.queryKey)).toEqualTypeOf<
  Readonly<QueryState<InfiniteData<TodoPage, number>, Error>> | undefined
>()

// A key carries no error type: the error type is Error, even for a
// definition that gives another, unless the generics give it along with the
// data type.
expectTypeOf(client.getQueryState(detail.queryKey)).toEqualTypeOf<
  Readonly<QueryState<Todo, Error>> | undefined
>()
expectTypeOf(
  client.getQueryState<Todo, ApiError>(detail.queryKey),
).toEqualTypeOf<Readonly<QueryState<Todo, ApiError>> | undefined>()

// A generic for the data is checked against what the key holds.
// @ts-expect-error -- the key holds a todo, not a list
client.getQueryState<Todo[]>(todoQuery.queryKey)

// A key written out carries no type: the generic gives it, and without one
// the data is unknown.
expectTypeOf(client.getQueryState<Todo[]>(['todos'])?.data).toEqualTypeOf<
  Todo[] | undefined
>()
expectTypeOf(client.getQueryState(['todos'])?.data).toBeUnknown()

// It's read-only, like the state a cache callback gets: a write there would
// change the query's state behind its back.
const todoState = client.getQueryState(todoQuery.queryKey)

if (todoState) {
  // @ts-expect-error -- read-only
  todoState.status = 'error'
}

// The state has TanStack Query's field names, and the four older ones until
// 2.0: these fields and no others, nothing of what the query keeps besides.
expectTypeOf<QueryState<Todo, ApiError>>().toEqualTypeOf<{
  data: Todo | undefined
  dataUpdatedAt: number
  dataUpdateCount: number
  status: QueryStatus
  error: ApiError | null
  errorUpdatedAt: number
  errorUpdateCount: number
  fetchStatus: FetchStatus
  fetchFailureCount: number
  fetchFailureReason: ApiError | null
  fetchMeta: FetchMeta | null
  isInvalidated: boolean
  updatedAt: number
  isFetching: boolean
  failureCount: number
  failureReason: ApiError | null
}>()

// fetchMeta tells which way an infinite query's latest fetch adds a page.
expectTypeOf<FetchMeta>().toEqualTypeOf<{
  fetchMore?: { direction: FetchDirection }
}>()
expectTypeOf<FetchDirection>().toEqualTypeOf<'forward' | 'backward'>()

// getQueriesData and setQueriesData

// The data type is the generic, for every match, and each key in the pairs
// carries it.
expectTypeOf(
  client.getQueriesData<Todo[]>({ queryKey: ['todos', 'list'] }),
).toEqualTypeOf<Array<[DataTag<QueryKey, Todo[]>, Todo[] | undefined]>>()

// Without one the data is unknown.
expectTypeOf(client.getQueriesData({ queryKey: ['todos'] })).toEqualTypeOf<
  Array<[DataTag<QueryKey, unknown>, unknown]>
>()

// The filters are required; {} matches every query.
// @ts-expect-error -- no filters
client.getQueriesData()

// An updater gets each match's data with that type, undefined while a match
// holds none, and the pairs have it too.
expectTypeOf(
  client.setQueriesData<Todo[]>({ queryKey: ['todos', 'list'] }, (todos) => {
    expectTypeOf(todos).toEqualTypeOf<Todo[] | undefined>()

    return todos?.filter((todo) => todo.id !== id)
  }),
).toEqualTypeOf<Array<[DataTag<QueryKey, Todo[]>, Todo[] | undefined]>>()

// A value goes into every match. It doesn't give the type: without a generic
// the data is unknown.
client.setQueriesData<Todo[]>({ queryKey: ['todos', 'list'] }, [])
expectTypeOf(
  client.setQueriesData({ queryKey: ['todos', 'list'] }, [newTodo]),
).toEqualTypeOf<Array<[DataTag<QueryKey, unknown>, unknown]>>()

// Without a generic, the updater's parameter gives the type, the way it does
// for setQueryData with a key written out.
expectTypeOf(
  client.setQueriesData(
    { queryKey: ['todos', 'list'] },
    (todos: Todo[] | undefined) => todos?.slice(1),
  ),
).toEqualTypeOf<Array<[DataTag<QueryKey, Todo[]>, Todo[] | undefined]>>()

// A parameter typed without undefined is an error: a match that holds no
// data yet passes undefined.
client.setQueriesData(
  { queryKey: ['todos', 'list'] },
  // @ts-expect-error -- todos may be undefined
  (todos: Todo[]) => todos.slice(1),
)

// With neither, the data is unknown.
// @ts-expect-error -- todos is unknown
client.setQueriesData({ queryKey: ['todos'] }, (todos) => todos?.slice(1))

// Data of another type is an error, and so is null.
// @ts-expect-error -- returns a number, not the list
client.setQueriesData<Todo[]>({ queryKey: ['todos'] }, (todos) => todos?.length)
// @ts-expect-error -- null isn't the data
client.setQueriesData<Todo[]>({ queryKey: ['todos'] }, null)

// A rollback puts each list back from what onMutate read: a key from the
// pairs gives setQueryData the type, with no generic to write.
mutationOptions({
  mutationFn: (todoId: number) => http.delete(`/api/todos/${todoId}`),
  onMutate: () => ({
    previous: client.getQueriesData<Todo[]>({ queryKey: ['todos', 'list'] }),
  }),
  onError: (_error, _todoId, context) => {
    context?.previous.forEach(([key, todos]) => {
      client.setQueryData(key, todos)
      // @ts-expect-error -- a todo isn't the list
      client.setQueryData(key, saved)
    })
  },
})
