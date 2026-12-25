// Type tests for injectQueries: compiled by `pnpm test:types`, never run.
import type { HttpClient } from '@angular/common/http'
import type { Signal } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  injectQueries,
  keepPreviousData,
  queryOptions,
  type FetchStatus,
  type InjectQueriesOptions,
  type QueryKey,
  type QueryResult,
  type RefetchOptions,
} from 'ngx-signal-query'

type Todo = { id: number; title: string; done: boolean }

declare const http: HttpClient
declare const ids: number[]

// Entries with keepPreviousData keep the data type of queryFn.
const todos = injectQueries(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: () => http.get<Todo>(`/api/todos/${id}`),
    placeholderData: keepPreviousData,
  })),
}))

expectTypeOf(todos()[0].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(todos()[0].isFetched()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].isFetchedAfterMount()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].fetchStatus()).toEqualTypeOf<FetchStatus>()
expectTypeOf(todos()[0].isRefetching()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].isLoadingError()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].isRefetchError()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].isEnabled()).toEqualTypeOf<boolean>()
expectTypeOf(todos()[0].errorUpdatedAt()).toEqualTypeOf<number>()
expectTypeOf(todos()[0].errorUpdateCount()).toEqualTypeOf<number>()

// An entry's refetch() takes the options that a query's does.
expectTypeOf(todos()[0].refetch).parameters.toEqualTypeOf<
  [options?: RefetchOptions]
>()

// queryFn's context

// An entry's query function gets its key as any key, and a signal.
injectQueries(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: ({ queryKey, signal }) => {
      expectTypeOf(queryKey).toEqualTypeOf<QueryKey>()
      expectTypeOf(signal).toEqualTypeOf<AbortSignal>()

      return http.get<Todo>(`/api/todos/${id}`)
    },
  })),
}))

// Definitions with typed keys fit as entries.
const todoQuery = (id: number) =>
  queryOptions({
    queryKey: ['todo', id] as const,
    queryFn: ({ queryKey: [, todoId] }) =>
      http.get<Todo>(`/api/todos/${todoId}`),
  })
const fromDefinitions = injectQueries(() => ({ queries: ids.map(todoQuery) }))

expectTypeOf(fromDefinitions()[0].data()).toEqualTypeOf<Todo | undefined>()

// So do definitions whose placeholder function reads the previous query's key.
const todosPage = (status: 'open' | 'done', page: number) =>
  queryOptions({
    queryKey: ['todos', status, page] as const,
    queryFn: () => http.get<Todo[]>(`/api/todos?status=${status}&page=${page}`),
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[1] === status ? previousData : undefined,
  })
const firstPages = injectQueries(() => ({
  queries: [todosPage('open', 1), todosPage('done', 1)],
}))

expectTypeOf(firstPages()[0].data()).toEqualTypeOf<Todo[] | undefined>()

// The list may be read-only, such as definitions kept `as const` or a
// ReadonlyArray, and so may that of options typed InjectQueriesOptions.
const pinned = [todoQuery(1), todoQuery(2)] as const
const fromPinned = injectQueries(() => ({ queries: pinned }))

expectTypeOf(fromPinned()[0].data()).toEqualTypeOf<Todo | undefined>()

declare const shown: ReadonlyArray<ReturnType<typeof todoQuery>>

injectQueries(() => ({ queries: shown }))

const pinnedOptions: InjectQueriesOptions<Todo> = { queries: pinned }

injectQueries(() => pinnedOptions)

// select

// An entry's select gets the data of its queryFn, and data() has the type of
// what it gives.
const titles = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo>('/api/todos/1'),
      select: (todo) => {
        expectTypeOf(todo).toEqualTypeOf<Todo>()

        return todo.title
      },
    },
  ],
}))

expectTypeOf(titles()[0].data()).toEqualTypeOf<string | undefined>()

// Inside `ids.map()` it needs the type of its parameter written out: like the
// other options' functions there, it's typed before the data type is known.
// Written in a definition, it doesn't.
const titlesById = injectQueries(() => ({
  queries: ids.map((id) => ({
    ...todoQuery(id),
    select: (todo: Todo) => todo.title,
  })),
}))
const todoTitle = (id: number) =>
  queryOptions({ ...todoQuery(id), select: (todo) => todo.title })
const titlesFromDefinitions = injectQueries(() => ({
  queries: ids.map(todoTitle),
}))

expectTypeOf(titlesById()[0].data()).toEqualTypeOf<string | undefined>()
expectTypeOf(titlesFromDefinitions()[0].data()).toEqualTypeOf<
  string | undefined
>()

// A field that it adds to the data is in the type of data().
const numbered = injectQueries(() => ({
  queries: [
    { ...todoQuery(1), select: (todo) => ({ ...todo, number: 1 }) },
    { ...todoQuery(2), select: (todo) => ({ ...todo, number: 2 }) },
  ],
}))

expectTypeOf(numbered()[0].data()?.number).toEqualTypeOf<number | undefined>()

// The entry's other functions get the data of its queryFn, not what select
// gives.
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: ({ signal }) =>
        fetch('/api/todos/1', { signal }).then(
          (response) => response.json() as Promise<Todo>,
        ),
      select: (todo: Todo) => todo.title,
      placeholderData: (previous) => {
        expectTypeOf(previous).toEqualTypeOf<Todo | undefined>()

        return previous
      },
    },
  ],
}))

// The third type argument of InjectQueriesOptions is the type of what select
// gives.
const titleOptions: InjectQueriesOptions<Todo, Error, string> = {
  queries: ids.map(todoTitle),
}

expectTypeOf(injectQueries(() => titleOptions)()[0].data()).toEqualTypeOf<
  string | undefined
>()

// Results declared with a type that the queries don't give are an error, with
// a select or without.
declare function showUsers(
  users: Signal<Array<QueryResult<{ name: string }>>>,
): void

showUsers(
  // @ts-expect-error -- queryFn gives todos
  injectQueries(() => ({
    queries: ids.map((id) => ({
      queryKey: ['todo', id],
      queryFn: () => http.get<Todo>(`/api/todos/${id}`),
    })),
  })),
)
// @ts-expect-error -- select gives strings
showUsers(injectQueries(() => ({ queries: ids.map(todoTitle) })))

// refetchOnMount and retryOnMount

// An entry's functions get the state of its data. Inside `ids.map()` they
// don't, as refetchInterval's doesn't: TypeScript types the callback before
// it knows the data type, so the state's data is unknown there. Written in a
// definition, they get it (see query-options.ts).
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo>('/api/todos/1'),
      refetchOnMount: ({ state }) => {
        expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

        return !state.data?.done
      },
    },
  ],
}))

// A definition whose functions read its typed key fits as an entry, like one
// with an enabled function (see below).
const polledTodo = (id: number) =>
  queryOptions({
    queryKey: ['todo', id] as const,
    queryFn: ({ queryKey: [, todoId] }) =>
      http.get<Todo>(`/api/todos/${todoId}`),
    staleTime: ({ queryKey: [, todoId] }) => (todoId > 0 ? 'static' : 0),
    refetchInterval: ({ queryKey: [, todoId] }) => (todoId > 0 ? 5_000 : false),
    refetchOnMount: ({ queryKey: [, todoId] }) => todoId > 0,
    refetchOnWindowFocus: ({ queryKey: [, todoId] }) => todoId > 0,
    refetchOnReconnect: ({ queryKey: [, todoId] }) => todoId > 0,
    retryOnMount: ({ queryKey: [, todoId] }) => todoId > 0,
  })

injectQueries(() => ({ queries: [polledTodo(1), polledTodo(2)] }))

// enabled

// An entry's function gets its query, typed by the entry's data, and a
// definition whose function reads its typed key fits as an entry.
const gatedTodo = (id: number) =>
  queryOptions({
    queryKey: ['todo', id] as const,
    queryFn: ({ queryKey: [, todoId] }) =>
      http.get<Todo>(`/api/todos/${todoId}`),
    enabled: ({ queryKey: [, todoId] }) => todoId > 0,
  })

injectQueries(() => ({
  queries: [
    gatedTodo(1),
    {
      queryKey: ['todo', 2],
      queryFn: () => http.get<Todo>('/api/todos/2'),
      enabled: ({ state }) => {
        expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

        return state.status !== 'error'
      },
    },
  ],
}))
