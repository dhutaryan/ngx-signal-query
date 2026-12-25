// Type tests for infiniteQueryOptions: compiled by `pnpm test:types`, never run.
import type { HttpClient } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import type { Observable } from 'rxjs'
import {
  infiniteQueryOptions,
  injectInfiniteQuery,
  keepPreviousData,
  type DataTag,
  type DefinedInitialDataInfiniteOptions,
  type InfiniteData,
  type InfiniteQueryOptions,
  type QueryBooleanOption,
  type QueryClient,
  type QueryKey,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }
type TodoPage = { todos: Todo[]; nextCursor: number | null }

declare const http: HttpClient
declare const userId: number

// The page type comes from queryFn, the param type from initialPageParam.
const todos = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) => {
    expectTypeOf(pageParam).toEqualTypeOf<number>()

    return http.get<TodoPage>(`/api/todos?cursor=${pageParam}`)
  },
  initialPageParam: 0,
  getNextPageParam: (lastPage, allPages, lastPageParam, allPageParams) => {
    expectTypeOf(lastPage).toEqualTypeOf<TodoPage>()
    expectTypeOf(allPages).toEqualTypeOf<TodoPage[]>()
    expectTypeOf(lastPageParam).toEqualTypeOf<number>()
    expectTypeOf(allPageParams).toEqualTypeOf<number[]>()

    return lastPage.nextCursor
  },
})

// Its key carries the list's type.
expectTypeOf(todos).toEqualTypeOf<
  InfiniteQueryOptions<
    TodoPage,
    Error,
    InfiniteData<TodoPage, number>,
    DataTag<string[], InfiniteData<TodoPage, number>>,
    number
  >
>()

// The query function gets the key with the type queryKey has, a signal and
// the page's param, and nothing else: no direction.
infiniteQueryOptions({
  queryKey: ['todos', userId] as const,
  queryFn: (context) => {
    const { queryKey, signal, pageParam } = context

    expectTypeOf<keyof typeof context>().toEqualTypeOf<
      'queryKey' | 'signal' | 'pageParam'
    >()
    expectTypeOf(queryKey).toEqualTypeOf<readonly ['todos', number]>()
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
    expectTypeOf(pageParam).toEqualTypeOf<string>()

    return http.get<TodoPage>(`/api/users/${queryKey[1]}/todos?${pageParam}`)
  },
  initialPageParam: '',
  getNextPageParam: (lastPage) => lastPage.nextCursor?.toString(),
})

// A cursor of another type than initialPageParam's is an error.
infiniteQueryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<TodoPage>('/api/todos'),
  initialPageParam: 0,
  // @ts-expect-error -- a string cursor where the param is a number
  getNextPageParam: (lastPage) => String(lastPage.nextCursor),
})

// A first page asked for with no cursor: the param type is written out, as
// null alone would be the param's whole type.
const feed = infiniteQueryOptions({
  queryKey: ['feed'],
  queryFn: ({ pageParam }) => {
    expectTypeOf(pageParam).toEqualTypeOf<string | null>()

    return http.get<{ items: string[]; next: string | null }>(
      `/api/feed?after=${pageParam ?? ''}`,
    )
  },
  initialPageParam: null as string | null,
  getNextPageParam: (lastPage) => lastPage.next,
})

expectTypeOf(feed.initialPageParam).toEqualTypeOf<string | null>()

// Both directions, with maxPages.
infiniteQueryOptions({
  queryKey: ['todos', 'window'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  getPreviousPageParam: (firstPage, allPages, firstPageParam) => {
    expectTypeOf(firstPage).toEqualTypeOf<TodoPage>()
    expectTypeOf(firstPageParam).toEqualTypeOf<number>()

    return firstPageParam > 0 ? firstPageParam - 20 : null
  },
  maxPages: 3,
})

// initialData, placeholderData and structuralSharing have the pages' type.
infiniteQueryOptions({
  queryKey: ['todos', 'seeded'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [{ todos: [], nextCursor: 20 }], pageParams: [0] },
  placeholderData: keepPreviousData,
  structuralSharing: (oldData, newData) => {
    expectTypeOf(oldData).toEqualTypeOf<
      InfiniteData<TodoPage, number> | undefined
    >()

    return newData
  },
})

infiniteQueryOptions({
  queryKey: ['todos', 'seeded'],
  queryFn: () => http.get<TodoPage>('/api/todos'),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  // @ts-expect-error -- one page isn't the pages
  initialData: { todos: [], nextCursor: null },
})

// A definition seeded with pages that are always there says so in its type.
const seededPages = infiniteQueryOptions({
  queryKey: ['todos', 'seeded'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [], pageParams: [] },
})

expectTypeOf(seededPages).toEqualTypeOf<
  DefinedInitialDataInfiniteOptions<
    TodoPage,
    Error,
    InfiniteData<TodoPage, number>,
    DataTag<string[], InfiniteData<TodoPage, number>>,
    number
  >
>()

// One whose seed may be undefined doesn't.
declare const cachedPages: InfiniteData<TodoPage, number> | undefined

const maybeSeededPages = infiniteQueryOptions({
  queryKey: ['todos', 'seeded'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: () => cachedPages,
})

expectTypeOf(maybeSeededPages).toEqualTypeOf<
  InfiniteQueryOptions<
    TodoPage,
    Error,
    InfiniteData<TodoPage, number>,
    DataTag<string[], InfiniteData<TodoPage, number>>,
    number
  >
>()

// A query function that takes no context fits.
const plain: () => Observable<TodoPage> = () => http.get<TodoPage>('/api/todos')

infiniteQueryOptions({
  queryKey: ['todos'],
  queryFn: plain,
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})

// A definition with a typed key fits where any key is expected, such as a
// helper typed with InfiniteQueryOptions.
declare function withAnyKey(
  options: InfiniteQueryOptions<
    TodoPage,
    Error,
    InfiniteData<TodoPage, number>,
    QueryKey,
    number
  >,
): void

withAnyKey(todos)

// A list whose query function reads the page's param takes an option's
// function typed with the list's data, and getNextPageParam still gets a page.
const unlessPagesFailed: QueryBooleanOption<InfiniteData<TodoPage, number>> = ({
  state,
}) => state.status !== 'error'
const pagesWithEnabled = infiniteQueryOptions({
  queryKey: ['todos', 'pages'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => {
    expectTypeOf(lastPage).toEqualTypeOf<TodoPage>()

    return lastPage.nextCursor
  },
  enabled: unlessPagesFailed,
})

expectTypeOf(injectInfiniteQuery(() => pagesWithEnabled).data()).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// select

// It gets all the pages with their params, not one page.
expectTypeOf<
  InfiniteQueryOptions<TodoPage, Error, number, QueryKey, number>['select']
>().toEqualTypeOf<
  ((data: InfiniteData<TodoPage, number>) => number) | undefined
>()

// A definition with a select gives its lists what select gives, and its key
// still carries the pages that the cache holds.
declare const client: QueryClient

const pageCount = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  select: (data) => {
    expectTypeOf(data).toEqualTypeOf<InfiniteData<TodoPage, number>>()

    return data.pages.length
  },
})

expectTypeOf(pageCount).toEqualTypeOf<
  InfiniteQueryOptions<
    TodoPage,
    Error,
    number,
    DataTag<string[], InfiniteData<TodoPage, number>>,
    number
  >
>()
expectTypeOf(injectInfiniteQuery(() => pageCount).data()).toEqualTypeOf<
  number | undefined
>()
expectTypeOf(client.getQueryData(pageCount.queryKey)).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()

// One made of another definition takes a select too: inline, or written apart,
// such as a generic one that fits any list.
const firstPages =
  (count: number) =>
  <TPage>({ pages }: InfiniteData<TPage, number>): TPage[] =>
    pages.slice(0, count)
const titles = infiniteQueryOptions({
  ...todos,
  select: ({ pages }) =>
    pages.flatMap((page) => page.todos.map((todo) => todo.title)),
})
const preview = infiniteQueryOptions({ ...todos, select: firstPages(1) })

expectTypeOf(injectInfiniteQuery(() => titles).data()).toEqualTypeOf<
  string[] | undefined
>()
expectTypeOf(injectInfiniteQuery(() => preview).data()).toEqualTypeOf<
  TodoPage[] | undefined
>()

// A field that select adds to the pages is in the type of data().
const counted = infiniteQueryOptions({
  ...todos,
  select: (data) => ({ ...data, count: data.pages.length }),
})

expectTypeOf(injectInfiniteQuery(() => counted).data()?.count).toEqualTypeOf<
  number | undefined
>()

// With a seed that's always there, data() always has what select gives. The
// key still carries the pages.
const seededPageCount = infiniteQueryOptions({
  ...seededPages,
  select: ({ pages }) => pages.length,
})
const seededCounted = infiniteQueryOptions({
  ...seededPages,
  select: (data) => ({ ...data, count: data.pages.length }),
})

expectTypeOf(
  injectInfiniteQuery(() => seededPageCount).data(),
).toEqualTypeOf<number>()
expectTypeOf(client.getQueryData(seededPageCount.queryKey)).toEqualTypeOf<
  InfiniteData<TodoPage, number> | undefined
>()
expectTypeOf(
  injectInfiniteQuery(() => seededCounted).data().count,
).toEqualTypeOf<number>()
