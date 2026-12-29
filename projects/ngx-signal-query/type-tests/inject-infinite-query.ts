// Type tests for injectInfiniteQuery: compiled by `pnpm test:types`, never run.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import type { Injector } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  infiniteQueryOptions,
  injectInfiniteQuery,
  keepPreviousData,
  type DefinedInfiniteQueryResult,
  type DefinedQueryResult,
  type FetchStatus,
  type InfiniteData,
  type InfiniteQueryResult,
  type QueryKey,
  type QueryResult,
  type QueryStatus,
  type RefetchOptions,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }
type TodoPage = { todos: Todo[]; nextCursor: number | null }

declare const http: HttpClient
declare const filter: () => string

// data() holds the pages and their params, typed from the options.
const todos = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
}))

expectTypeOf(todos.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()
expectTypeOf(todos.error()).toEqualTypeOf<Error | null>()
expectTypeOf(todos.isFetched()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchedAfterMount()).toEqualTypeOf<boolean>()
expectTypeOf(todos.fetchStatus()).toEqualTypeOf<FetchStatus>()
expectTypeOf(todos.isRefetching()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isLoadingError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isRefetchError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isEnabled()).toEqualTypeOf<boolean>()
expectTypeOf(todos.errorUpdatedAt()).toEqualTypeOf<number>()
expectTypeOf(todos.errorUpdateCount()).toEqualTypeOf<number>()

// refetch() takes the options that a query's does.
expectTypeOf(todos.refetch).parameters.toEqualTypeOf<
  [options?: RefetchOptions]
>()

// A Promise page, and a key with `as const`, whose type the query function
// gets.
injectInfiniteQuery(() => ({
  queryKey: ['todos', filter()] as const,
  queryFn: async ({ queryKey, pageParam, signal }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', string]>()

    const response = await fetch(
      `/api/todos?filter=${queryKey[1]}&cursor=${pageParam}`,
      { signal },
    )

    return (await response.json()) as TodoPage
  },
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  placeholderData: keepPreviousData,
}))

// The placeholder function gets the query that the pages come from, with the
// pages' type and the key's, so it can keep the results of a search while a
// longer one loads.
injectInfiniteQuery(() => ({
  queryKey: ['todos', filter()] as const,
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?filter=${filter()}&cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  placeholderData: (previousData, previousQuery) => {
    expectTypeOf(previousQuery?.state.data).toEqualTypeOf<
      InfiniteData<TodoPage, number> | undefined
    >()

    return previousQuery && filter().startsWith(previousQuery.queryKey[1])
      ? previousData
      : undefined
  },
}))

// A definition made with infiniteQueryOptions, spread with more options.
const definition = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})
const fromDefinition = injectInfiniteQuery(() => ({
  ...definition,
  enabled: filter() !== '',
}))

expectTypeOf(fromDefinition.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// The generics written out, the page type first, as for injectQuery.
const typed = injectInfiniteQuery<TodoPage, Error, QueryKey, number>(() => ({
  queryKey: ['todos'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
}))

expectTypeOf(typed.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// The page fields: signals, and functions whose promise gives the data and
// the error, as refetch() does.
expectTypeOf(todos.hasNextPage()).toEqualTypeOf<boolean>()
expectTypeOf(todos.hasPreviousPage()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchingNextPage()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchingPreviousPage()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchNextPageError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.isFetchPreviousPageError()).toEqualTypeOf<boolean>()
expectTypeOf(todos.fetchNextPage).returns.resolves.toEqualTypeOf<{
  data: InfiniteData<TodoPage, number> | undefined
  error: Error | null
}>()
expectTypeOf(todos.fetchPreviousPage).returns.resolves.toEqualTypeOf<{
  data: InfiniteData<TodoPage, number> | undefined
  error: Error | null
}>()

// fetchNextPage() and fetchPreviousPage() take throwOnError, like
// refetch(), but not cancelRefetch: a page waits for a fetch in flight,
// whatever it is.
expectTypeOf(todos.fetchNextPage).parameters.toEqualTypeOf<
  [options?: { throwOnError?: boolean }]
>()
expectTypeOf(todos.fetchPreviousPage).parameters.toEqualTypeOf<
  [options?: { throwOnError?: boolean }]
>()
// @ts-expect-error -- a page waits for a fetch in flight
todos.fetchNextPage({ cancelRefetch: false })

// initialData

// A list seeded with pages that are always there has data from its first
// read, like a query with such a seed.
declare const savedPage: TodoPage

const seeded = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [savedPage], pageParams: [0] },
}))

expectTypeOf(seeded.data()).toEqualTypeOf<InfiniteData<TodoPage, number>>()

// So is one made of a definition with such a seed.
const seededDefinition = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: () => ({ pages: [savedPage], pageParams: [0] }),
})

expectTypeOf(injectInfiniteQuery(() => seededDefinition).data()).toEqualTypeOf<
  InfiniteData<TodoPage, number>
>()

// The error type written out stays, inline and in a definition.
const seededWithError = injectInfiniteQuery<
  TodoPage,
  HttpErrorResponse,
  QueryKey,
  number
>(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [savedPage], pageParams: [0] },
}))

expectTypeOf(seededWithError.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number>
>()
expectTypeOf(seededWithError.error()).toEqualTypeOf<HttpErrorResponse | null>()

const seededDefinitionWithError = infiniteQueryOptions<
  TodoPage,
  HttpErrorResponse,
  QueryKey,
  number
>({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [savedPage], pageParams: [0] },
})

expectTypeOf(
  injectInfiniteQuery(() => seededDefinitionWithError).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// So does the defined data, with an injector given for a list made outside
// an injection context.
declare const injector: Injector

const seededWithInjector = injectInfiniteQuery(
  () => ({
    queryKey: ['todos', 'infinite'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialData: { pages: [savedPage], pageParams: [0] },
  }),
  { injector },
)

expectTypeOf(seededWithInjector.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number>
>()

// A seed that may be undefined leaves undefined in.
const maybeSeeded = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData:
    filter() === '' ? { pages: [savedPage], pageParams: [0] } : undefined,
}))

expectTypeOf(maybeSeeded.data()).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// Only data() changes here too: fetchNextPage() resolves with data that may
// be undefined.
expectTypeOf(seeded.status()).toEqualTypeOf<QueryStatus>()
expectTypeOf(seeded.fetchNextPage).returns.resolves.toEqualTypeOf<{
  data: InfiniteData<TodoPage, number> | undefined
  error: Error | null
}>()

// Its type can be written out, and it fits where any list's result goes.
declare function showSaved(
  list: DefinedInfiniteQueryResult<InfiniteData<TodoPage, number>>,
): void
declare function showAny(
  list: InfiniteQueryResult<InfiniteData<TodoPage, number>>,
): void

showSaved(seeded)
showAny(seeded)

// select

// It gets all the pages with their params, and data() has the type of what it
// gives. So has the data that fetchNextPage() resolves with, while the page
// options still get a page.
const titles = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => {
    expectTypeOf(lastPage).toEqualTypeOf<TodoPage>()

    return lastPage.nextCursor
  },
  select: (data) => {
    expectTypeOf(data).toEqualTypeOf<InfiniteData<TodoPage, number>>()

    return data.pages.flatMap((page) => page.todos.map((todo) => todo.title))
  },
}))

expectTypeOf(titles.data()).toEqualTypeOf<string[] | undefined>()
expectTypeOf(titles.fetchNextPage).returns.resolves.toEqualTypeOf<{
  data: string[] | undefined
  error: Error | null
}>()

// A list seeded with pages that are always there always has what select gives.
const seededTitles = injectInfiniteQuery(() => ({
  ...seededDefinition,
  select: ({ pages }) =>
    pages.flatMap((page) => page.todos.map((todo) => todo.title)),
}))

expectTypeOf(seededTitles.data()).toEqualTypeOf<string[]>()

// A field that it adds to the pages is in the type of data(), with a seed and
// without one.
const counted = injectInfiniteQuery(() => ({
  ...definition,
  select: (data) => ({ ...data, count: data.pages.length }),
}))
const seededCounted = injectInfiniteQuery(() => ({
  ...seededDefinition,
  select: (data) => ({ ...data, count: data.pages.length }),
}))

expectTypeOf(counted.data()?.count).toEqualTypeOf<number | undefined>()
expectTypeOf(seededCounted.data().count).toEqualTypeOf<number>()

// The third type argument is the type of what select gives.
const pageCount = injectInfiniteQuery<
  TodoPage,
  HttpErrorResponse,
  number,
  QueryKey,
  number
>(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  select: ({ pages }) => pages.length,
}))

expectTypeOf(pageCount.data()).toEqualTypeOf<number | undefined>()
expectTypeOf(pageCount.error()).toEqualTypeOf<HttpErrorResponse | null>()

// A result declared with a type that the list doesn't give is an error, with
// a select or without.
declare function showUsers(
  list: InfiniteQueryResult<InfiniteData<{ users: string[] }, number>>,
): void

showUsers(
  // @ts-expect-error -- the pages hold todos
  injectInfiniteQuery(() => ({
    queryKey: ['todos', 'infinite'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  })),
)
showUsers(
  // @ts-expect-error -- select gives a number
  injectInfiniteQuery(() => ({
    ...definition,
    select: ({ pages }) => pages.length,
  })),
)

// staleTime

// Its function gets the query of the pages, with the key's type.
injectInfiniteQuery(() => ({
  queryKey: ['todos', filter()] as const,
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  staleTime: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', string]>()
    expectTypeOf(state.data).toEqualTypeOf<
      InfiniteData<TodoPage, number> | undefined
    >()

    // A long list costs a request per page to refetch.
    return (state.data?.pages.length ?? 0) < 5 ? 0 : 60_000
  },
}))

// refetchOnMount and retryOnMount

// Their functions get the query of the pages, with the key's type.
injectInfiniteQuery(() => ({
  queryKey: ['todos', filter()] as const,
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  refetchOnMount: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', string]>()
    expectTypeOf(state.data).toEqualTypeOf<
      InfiniteData<TodoPage, number> | undefined
    >()

    // A long list costs a request per page to refetch.
    return (state.data?.pages.length ?? 0) < 5
  },
}))

// enabled

// Its function gets the query of the pages, with the key's type.
injectInfiniteQuery(() => ({
  queryKey: ['todos', filter()] as const,
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  enabled: ({ queryKey, state }) => {
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', string]>()
    expectTypeOf(state.data).toEqualTypeOf<
      InfiniteData<TodoPage, number> | undefined
    >()

    return state.status !== 'error'
  },
}))

// isPending(), isSuccess() and isError()

// Inside a check, the value that its status is about has no undefined or null
// in its type, as for a query.
if (todos.isSuccess()) {
  expectTypeOf(todos.data()).toEqualTypeOf<InfiniteData<TodoPage, number>>()
}

if (todos.isError()) {
  expectTypeOf(todos.error()).toEqualTypeOf<Error>()
}

// A list's checks also rule their status out where they're false. So the last
// else of a chain has the pages...
if (todos.isPending()) {
  expectTypeOf(todos.data()).toEqualTypeOf<
    InfiniteData<TodoPage, number> | undefined
  >()
} else if (todos.isError()) {
  expectTypeOf(todos.error()).toEqualTypeOf<Error>()
} else {
  expectTypeOf(todos.data()).toEqualTypeOf<InfiniteData<TodoPage, number>>()
  expectTypeOf(todos.hasNextPage()).toEqualTypeOf<boolean>()
}

// ...and so does the code after an early return, also for a list that a
// function takes, and for what select gives.
const countPages = (
  list: InfiniteQueryResult<InfiniteData<TodoPage, number>>,
): number => {
  if (list.isPending() || list.isError()) return 0

  return list.data().pages.length
}
const countTitles = (): number => {
  if (titles.isPending() || titles.isError()) return 0

  return titles.data().length
}

countPages(todos)
countTitles()

// The same for a list that's spread into an object, next to a plain field.
const titled = { ...todos, title: 'Todos' }

if (!titled.isPending() && !titled.isError()) {
  expectTypeOf(titled.data()).toEqualTypeOf<InfiniteData<TodoPage, number>>()
}

// The other values keep their types inside a check, as for a query.
if (todos.isSuccess()) {
  expectTypeOf(todos.error()).toEqualTypeOf<Error | null>()
}

// A seeded list can be read inside isPending() too, though it's never pending.
if (seeded.isPending()) {
  expectTypeOf(seeded.data()).toEqualTypeOf<InfiniteData<TodoPage, number>>()
}

if (seeded.isError()) {
  expectTypeOf(seeded.error()).toEqualTypeOf<Error>()
}

// A list fits where a query of its pages does, seeded or not.
expectTypeOf(todos).toExtend<QueryResult<InfiniteData<TodoPage, number>>>()
expectTypeOf(seeded).toExtend<
  DefinedQueryResult<InfiniteData<TodoPage, number>>
>()
