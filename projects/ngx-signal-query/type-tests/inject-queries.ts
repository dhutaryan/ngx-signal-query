// Type tests for injectQueries: compiled by `pnpm test:types`, never run.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import type { Signal } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  injectQueries,
  keepPreviousData,
  queryOptions,
  type DefinedInitialDataOptions,
  type DefinedQueryResult,
  type FetchStatus,
  type InjectQueriesOptions,
  type QueryKey,
  type QueryOptions,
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

// A fetch in a mapped list gives the type of the data, too, or unknown when it
// doesn't say what it gives.
const mappedFetch = injectQueries(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: ({ signal }) =>
      fetch(`/api/todos/${id}`, { signal }).then(
        (response) => response.json() as Promise<Todo>,
      ),
  })),
}))
const mappedLoad = injectQueries(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: () => load(`/api/todos/${id}`),
  })),
}))

expectTypeOf(mappedFetch()[0].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(mappedLoad()[0].data()).toEqualTypeOf<unknown>()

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

expectTypeOf(fromPinned()).toEqualTypeOf<
  [QueryResult<Todo>, QueryResult<Todo>]
>()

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

// Without the select of its definition, a query gives its data.
const untitled = injectQueries(() => ({
  queries: [{ ...todoTitle(1), select: undefined }],
}))

expectTypeOf(untitled()[0].data()).toEqualTypeOf<Todo | undefined>()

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

// They get it also from a queryFn that takes its context, which TypeScript
// types in the same go.
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: ({ signal }) => load<Todo>('/api/todos/1', signal),
      select: (todo) => {
        expectTypeOf(todo).toEqualTypeOf<Todo>()

        return todo.title
      },
    },
  ],
}))

declare function load<T>(url: string, signal?: AbortSignal): Promise<T>

// Untyped data goes with any select.
declare const legacyApi: any // eslint-disable-line @typescript-eslint/no-explicit-any

injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => legacyApi.todo(1),
      select: (todo: Todo) => todo.title,
    },
  ],
}))

// A typed initialData gives such a query its data type.
const legacySeeded = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todos'],
      queryFn: () => legacyApi.todos(),
      initialData: pinnedTodos,
      retry: (count, error: HttpErrorResponse) =>
        error.status !== 404 && count < 3,
    },
  ],
}))

expectTypeOf(legacySeeded()[0].data()).toEqualTypeOf<Todo[]>()

// The type of another query's data doesn't.
const legacyGated = injectQueries(() => ({
  queries: [
    userQuery(),
    {
      queryKey: ['todo', 1],
      queryFn: () => legacyApi.todo(1),
      enabled: ({ state }) => state.status !== 'error',
    },
  ],
}))

expectTypeOf(legacyGated()[1].data()).toEqualTypeOf<unknown>()

// An untyped list is taken too. Its results have unknown data.
declare const legacyQueries: any[] // eslint-disable-line @typescript-eslint/no-explicit-any

const legacyTodos = injectQueries(() => ({ queries: legacyQueries }))

expectTypeOf(legacyTodos()[0].data()).toEqualTypeOf<unknown>()
expectTypeOf(legacyTodos()[0].error()).toEqualTypeOf<Error | null>()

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
      enabled: ({ queryKey, state }) => {
        expectTypeOf(queryKey).toEqualTypeOf<QueryKey>()
        expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

        return state.status !== 'error'
      },
    },
  ],
}))

// Different queries in one list

type User = { id: number; name: string }

declare const isAdmin: boolean

const userQuery = () =>
  queryOptions({
    queryKey: ['user'],
    queryFn: () => http.get<User>('/api/user'),
  })

// Each query of a list written out gives its result its own data type, as
// injectQuery does.
const page = injectQueries(() => ({ queries: [userQuery(), todoQuery(1)] }))

expectTypeOf(page()).toEqualTypeOf<[QueryResult<User>, QueryResult<Todo>]>()
expectTypeOf(page()[0].data()).toEqualTypeOf<User | undefined>()
expectTypeOf(page()[1].data()).toEqualTypeOf<Todo | undefined>()

// So does one written in the list. The functions in a list get one data type
// for all its queries, so a select belongs in queryOptions here, which gives it
// the type of its own query.
const written = injectQueries(() => ({
  queries: [
    userQuery(),
    queryOptions({
      ...todoQuery(1),
      select: (todo) => {
        expectTypeOf(todo).toEqualTypeOf<Todo>()

        return todo.title
      },
    }),
    {
      queryKey: ['todos', 'count'],
      queryFn: ({ signal }) =>
        fetch('/api/todos/count', { signal }).then(
          (response) => response.json() as Promise<{ count: number }>,
        ),
      refetchInterval: 5_000,
    },
  ],
}))

expectTypeOf(written()[0].data()).toEqualTypeOf<User | undefined>()
expectTypeOf(written()[1].data()).toEqualTypeOf<string | undefined>()
expectTypeOf(written()[2].data()).toEqualTypeOf<{ count: number } | undefined>()

// queryOptions takes nothing from the list: what a fetch in it gives stays the
// type of its data.
const fetched = injectQueries(() => ({
  queries: [
    queryOptions({
      queryKey: ['todo', 1],
      queryFn: () =>
        fetch('/api/todos/1').then(
          (response) => response.json() as Promise<Todo>,
        ),
    }),
    queryOptions({ queryKey: ['x'], queryFn: () => load('/api/x') }),
  ],
}))

expectTypeOf(fetched()[0].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(fetched()[1].data()).toEqualTypeOf<unknown>()

// Beside definitions, the functions of a query written in the list get its
// types.
injectQueries(() => ({
  queries: [
    userQuery(),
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

// So do those of a changed definition that another one follows.
const titleAndUser = injectQueries(() => ({
  queries: [
    {
      ...todoQuery(1),
      select: (todo) => {
        expectTypeOf(todo).toEqualTypeOf<Todo>()

        return todo.title
      },
    },
    userQuery(),
  ],
}))

expectTypeOf(titleAndUser()[0].data()).toEqualTypeOf<string | undefined>()
expectTypeOf(titleAndUser()[1].data()).toEqualTypeOf<User | undefined>()

// A fetch that doesn't say what it gives doesn't take the type of another
// query for its own.
const untyped = injectQueries(() => ({
  queries: [
    userQuery(),
    { queryKey: ['x'], queryFn: ({ signal }) => load('/api/x', signal) },
  ],
}))

expectTypeOf(untyped()[1].data()).toEqualTypeOf<unknown>()

// A mapped part of the list has one type, and the queries around it have
// their own.
const withTodos = injectQueries(() => ({
  queries: [userQuery(), ...ids.map(todoQuery)],
}))

expectTypeOf(withTodos()).toEqualTypeOf<
  [QueryResult<User>, ...Array<QueryResult<Todo>>]
>()

// A list may be long.
const five = [
  todoQuery(1),
  todoQuery(2),
  todoQuery(3),
  todoQuery(4),
  todoQuery(5),
] as const
const long = injectQueries(() => ({
  queries: [...five, ...five, ...five, ...five, userQuery()],
}))

expectTypeOf(long()[19].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(long()[20].data()).toEqualTypeOf<User | undefined>()

// The functions of an entry after such a part get the type of the list.
injectQueries(() => ({
  queries: [
    ...ids.map(todoQuery),
    {
      ...todoQuery(0),
      enabled: ({ state }) => {
        expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

        return !state.data?.done
      },
    },
  ],
}))

// Lists that change

// Each list that the options function may return keeps its types, and an empty
// one leaves an index and a comparison of the length to the others.
const guarded = injectQueries(() => {
  if (!isAdmin) return { queries: [] }

  return { queries: [userQuery(), todoQuery(1)] }
})

expectTypeOf(guarded()[0]?.data()).toEqualTypeOf<User | undefined>()
expectTypeOf(guarded()[1]?.data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(guarded().length === 0).toEqualTypeOf<boolean>()

// So does each one that differs only by a select.
const shortened = injectQueries(() => {
  if (!isAdmin) {
    return {
      queries: [
        {
          queryKey: ['todo', 1],
          queryFn: () => http.get<Todo>('/api/todos/1'),
        },
      ],
    }
  }

  return {
    queries: [
      {
        queryKey: ['todo', 1],
        queryFn: () => http.get<Todo>('/api/todos/1'),
        select: (todo) => todo.title,
      },
    ],
  }
})

expectTypeOf(shortened()[0].data()).toEqualTypeOf<string | Todo | undefined>()

// An entry may be one query or another, also with a function in one of them.
const either = injectQueries(() => ({
  queries: [userQuery(), isAdmin ? todoTitle(1) : todoQuery(1)],
}))
const eitherGated = injectQueries(() => ({
  queries: [
    isAdmin
      ? { ...todoQuery(1), enabled: ({ state }) => !state.data?.done }
      : todoQuery(1),
  ],
}))

const eitherSelected = injectQueries(() => ({
  queries: [
    isAdmin
      ? { ...todoQuery(1), staleTime: 0 }
      : { ...todoQuery(1), select: (todo: Todo) => todo.title },
  ],
}))

expectTypeOf(either()[1].data()).toEqualTypeOf<string | Todo | undefined>()
expectTypeOf(either()[1].error()).toEqualTypeOf<Error | null>()
expectTypeOf(eitherGated()[0].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(eitherSelected()[0].data()).toEqualTypeOf<
  string | Todo | undefined
>()

// So may each query of a list that isn't written out in the call.
const several = [userQuery(), todoQuery(1)]
const fromSeveral = injectQueries(() => ({ queries: several }))
const changed = [
  { ...todoQuery(1), staleTime: 0 },
  { ...todoQuery(2), select: (todo: Todo) => todo.title },
]
const fromChanged = injectQueries(() => ({ queries: changed }))

expectTypeOf(fromSeveral()[0].data()).toEqualTypeOf<User | Todo | undefined>()
expectTypeOf(fromChanged()[0].data()).toEqualTypeOf<string | Todo | undefined>()

// initialData

// A query that it always seeds has data from the start, as with injectQuery:
// the data of queryFn, or null when that's the seed.
const seeds = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todos'],
      queryFn: () => http.get<Todo[]>('/api/todos'),
      initialData: [],
    },
    {
      ...todoQuery(1),
      initialData: () => ({ id: 1, title: '', done: false }),
    },
    {
      queryKey: ['todo', 2],
      queryFn: () => http.get<Todo>('/api/todos/2'),
      initialData: null,
    },
    {
      ...todoQuery(3),
      initialData: () => pinnedTodos.find(({ id }) => id === 3),
    },
    todoQuery(4),
    {
      ...todoQuery(5),
      initialData: isAdmin ? { id: 5, title: '', done: false } : undefined,
    },
    {
      ...todoQuery(6),
      initialData: { id: 6, title: '', done: false },
      select: (todo: Todo) => todo.title,
    },
  ],
}))

declare const pinnedTodos: Todo[]

expectTypeOf(seeds()[0].data()).toEqualTypeOf<Todo[]>()
expectTypeOf(seeds()[1].data()).toEqualTypeOf<Todo>()
expectTypeOf(seeds()[2].data()).toEqualTypeOf<Todo | null>()
expectTypeOf(seeds()[3].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(seeds()[4].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(seeds()[5].data()).toEqualTypeOf<Todo | undefined>()
expectTypeOf(seeds()[6].data()).toEqualTypeOf<string>()

// The seed may be of a wider type than what queryFn gives. The data is of that
// type then, as with injectQuery.
type Job = { id: number; status: 'idle' | 'running' }

const jobs = injectQueries(() => ({
  queries: [
    {
      queryKey: ['job', 1],
      queryFn: () => http.get<Job | null>('/api/jobs/1'),
      initialData: { id: 1, status: 'idle' },
    },
  ],
}))

expectTypeOf(jobs()[0].data()).toEqualTypeOf<{
  id: number
  status: string
} | null>()

// Without a seed there's no data at first, whatever select gives later.
const maybeSeeded = injectQueries(() => ({
  queries: [
    {
      queryKey: ['job', 2],
      queryFn: () => http.get<Job>('/api/jobs/2'),
      initialData: isAdmin ? { id: 2, status: 'idle' } : undefined,
      select: (job: { id: number }) => job.id,
    },
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo | undefined>('/api/todos/1'),
      initialData: isAdmin ? { id: 1, title: '', done: false } : undefined,
      select: (todo: Todo | undefined) => todo?.title ?? '',
    },
  ],
}))

expectTypeOf(maybeSeeded()[0].data()).toEqualTypeOf<number | undefined>()
expectTypeOf(maybeSeeded()[1].data()).toEqualTypeOf<string | undefined>()

// A seed of an unrelated type is an error.
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo>('/api/todos/1'),
      // @ts-expect-error -- a user isn't a todo
      initialData: { id: 1, name: '' },
    },
  ],
}))

// Error types

// Each result has the error type that its own query names, and the default one
// if it names none.
const userWithHttpError = () =>
  queryOptions<User, HttpErrorResponse>({
    queryKey: ['user'],
    queryFn: () => http.get<User>('/api/user'),
  })
const errors = injectQueries(() => ({
  queries: [
    userWithHttpError(),
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo>('/api/todos/1'),
    },
    {
      queryKey: ['todo', 2],
      queryFn: () => http.get<Todo>('/api/todos/2'),
      retry: (count, error: HttpErrorResponse) =>
        error.status !== 404 && count < 3,
    },
    { ...userWithHttpError(), initialData: { id: 1, name: '' } },
  ],
}))

expectTypeOf(errors()[0].error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(errors()[1].error()).toEqualTypeOf<Error | null>()
expectTypeOf(errors()[2].error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(errors()[3]).toEqualTypeOf<
  DefinedQueryResult<User, HttpErrorResponse>
>()

// The functions written beside such a definition get its error type, also next
// to a query that names none.
injectQueries(() => ({
  queries: [
    userQuery(),
    {
      ...userWithHttpError(),
      retry: (count, error) => {
        expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

        return error.status !== 404 && count < 3
      },
    },
  ],
}))

// A retry or a retryDelay names it also after a function that gets the query,
// which TypeScript types first.
const polledWithRetry = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => http.get<Todo>('/api/todos/1'),
      refetchInterval: ({ state }) => (state.data?.done ? false : 1_000),
      retry: (count, error: HttpErrorResponse) =>
        error.status !== 404 && count < 3,
    },
    {
      queryKey: ['todo', 2],
      queryFn: () => http.get<Todo>('/api/todos/2'),
      refetchInterval: ({ state }) => (state.data?.done ? false : 1_000),
      retryDelay: (count, error: HttpErrorResponse) =>
        error.status === 429 ? 10_000 : count * 1_000,
    },
  ],
}))

expectTypeOf(
  polledWithRetry()[0].error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  polledWithRetry()[1].error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// unknown is such a type, too, when a query names it.
const userWithUnknownError = () =>
  queryOptions<User, unknown>({
    queryKey: ['user'],
    queryFn: () => http.get<User>('/api/user'),
  })
const unknownErrors = injectQueries(() => ({
  queries: [
    { ...userWithUnknownError(), retry: 3 },
    {
      queryKey: ['user'],
      queryFn: () => http.get<User>('/api/user'),
      retry: (count, error: unknown) => error instanceof Error && count < 3,
    },
  ],
}))

expectTypeOf(unknownErrors()[0].error()).toEqualTypeOf<unknown>()
expectTypeOf(unknownErrors()[1].error()).toEqualTypeOf<unknown>()

// Wrong entries

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const legacyQuery: QueryOptions<any, any, any>

// Each query is checked against its own types.
injectQueries(() => ({
  queries: [
    userQuery(),
    // @ts-expect-error -- an entry can't be missing
    isAdmin ? todoQuery(1) : undefined,
  ],
}))
injectQueries(() => ({
  queries: [
    userQuery(),
    // @ts-expect-error -- initialData of another type
    { ...todoQuery(1), initialData: { id: 'x' } },
  ],
}))
injectQueries(() => ({
  queries: [
    userQuery(),
    // @ts-expect-error -- a select over the data of another query
    { ...todoQuery(1), select: (user: User) => user.name },
  ],
}))
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => fetch('/api/todos/1').then((response) => response.json()),
    },
    // @ts-expect-error -- untyped data beside it doesn't make any option right
    { ...todoQuery(1), staleTime: 'long' },
  ],
}))
injectQueries(() => ({
  queries: [
    {
      queryKey: ['todo', 1],
      queryFn: () => fetch('/api/todos/1').then((response) => response.json()),
    },
    // @ts-expect-error -- nor a select over the data of another query
    { ...todoQuery(1), select: (user: User) => user.name },
  ],
}))
injectQueries(() => ({
  queries: [
    legacyQuery,
    // @ts-expect-error -- nor does an untyped definition
    { ...todoQuery(1), staleTime: 'long' },
  ],
}))
injectQueries(() => ({
  queries: [
    {
      ...userWithHttpError(),
      // @ts-expect-error -- the definition's functions take HTTP errors
      retry: (count, error: { code: string }) => error.code !== 'E1',
    },
  ],
}))
injectQueries(() => ({
  queries: [
    userQuery(),
    {
      // @ts-expect-error -- a key is an array
      queryKey: 'todos',
      queryFn: () => http.get<Todo[]>('/api/todos'),
    },
  ],
}))
// @ts-expect-error -- there's no list
injectQueries(() => ({}))
// Also beside a query whose data has fewer fields: the placeholder fits that
// one's type.
injectQueries(() => ({
  queries: [
    { queryKey: ['id'], queryFn: () => http.get<{ id: number }>('/api/id') },
    {
      queryKey: ['user'],
      queryFn: () => http.get<User>('/api/user'),
      // @ts-expect-error -- a user has a name
      placeholderData: { id: 1 },
    },
  ],
}))
injectQueries(() => ({
  // @ts-expect-error -- one of the lists has a wrong option
  queries: isAdmin ? [userQuery()] : [{ ...userQuery(), staleTime: 'long' }],
}))

// Type arguments written out

// They are one set of types for the whole list, in the results and for the
// functions written in it.
const writtenTodos = injectQueries<Todo>(() => ({
  queries: [
    todoQuery(1),
    {
      queryKey: ['todo', 2],
      queryFn: () => http.get<Todo>('/api/todos/2'),
      enabled: ({ state }) => {
        expectTypeOf(state.data).toEqualTypeOf<Todo | undefined>()

        return !state.data?.done
      },
    },
  ],
}))

expectTypeOf(writtenTodos()).toEqualTypeOf<Array<QueryResult<Todo>>>()

const writtenErrors = injectQueries<Todo, HttpErrorResponse>(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: () => http.get<Todo>(`/api/todos/${id}`),
    retry: (count, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

      return error.status !== 404 && count < 3
    },
  })),
}))

expectTypeOf(writtenErrors()).toEqualTypeOf<
  Array<QueryResult<Todo, HttpErrorResponse>>
>()

const writtenTitles = injectQueries<Todo, Error, string>(() => ({
  queries: ids.map(todoTitle),
}))

expectTypeOf(writtenTitles()).toEqualTypeOf<Array<QueryResult<string>>>()

// What select gives is taken for that type, such as a tuple, and so is an
// initialData.
injectQueries<Todo, Error, [id: number, title: string]>(() => ({
  queries: [{ ...todoQuery(1), select: (todo) => [todo.id, todo.title] }],
}))
injectQueries<Job>(() => ({
  queries: [
    {
      queryKey: ['job', 1],
      queryFn: () => http.get<Job>('/api/jobs/1'),
      initialData: { id: 1, status: 'idle' },
    },
  ],
}))

// The list may hold a changed definition, although its functions take another
// key and another error.
injectQueries<Todo, HttpErrorResponse>(() => ({
  queries: [{ ...todoQuery(1), enabled: isAdmin }, todoQuery(2)],
}))

// @ts-expect-error -- a user isn't a todo
injectQueries<Todo>(() => ({ queries: [userQuery()] }))
injectQueries<Todo[]>(() => ({
  queries: [
    {
      // @ts-expect-error -- a key is an array
      queryKey: 'todos',
      queryFn: () => http.get<Todo[]>('/api/todos'),
    },
  ],
}))

// Results with a declared type

// It gives the functions written in the list their types, and the results
// their error type.
const declared: Signal<Array<QueryResult<Todo, HttpErrorResponse>>> =
  injectQueries(() => ({
    queries: ids.map((id) => ({
      queryKey: ['todo', id],
      queryFn: () => http.get<Todo>(`/api/todos/${id}`),
      refetchInterval: ({ state }) => (state.data?.done ? false : 1_000),
    })),
  }))

expectTypeOf(declared()[0].error()).toEqualTypeOf<HttpErrorResponse | null>()

// The error type also without a function.
const declaredPlain: Signal<Array<QueryResult<Todo, HttpErrorResponse>>> =
  injectQueries(() => ({
    queries: ids.map((id) => ({
      queryKey: ['todo', id],
      queryFn: () => http.get<Todo>(`/api/todos/${id}`),
    })),
  }))

expectTypeOf(
  declaredPlain()[0].error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// And a fetch that doesn't say what it gives, its type.
const loaded: Signal<Array<QueryResult<Todo>>> = injectQueries(() => ({
  queries: ids.map((id) => ({
    queryKey: ['todo', id],
    queryFn: () => load(`/api/todos/${id}`),
  })),
}))

expectTypeOf(loaded()[0].data()).toEqualTypeOf<Todo | undefined>()

// Generic code

// An app's own function may be generic over the data of its queries.
const both = <A, B>(
  first: () => QueryOptions<A>,
  second: () => QueryOptions<B>,
) => injectQueries(() => ({ queries: [first(), second()] }))
const bothResults = both(
  () => userQuery(),
  () => todoQuery(1),
)

expectTypeOf(bothResults()[0].data()).toEqualTypeOf<User | undefined>()
expectTypeOf(bothResults()[1].data()).toEqualTypeOf<Todo | undefined>()

// A query that's always seeded has data from the start there, too.
const savedEach = <T>(
  definition: (id: number) => DefinedInitialDataOptions<T>,
): Signal<Array<DefinedQueryResult<T>>> =>
  injectQueries(() => ({ queries: ids.map((id) => definition(id)) }))
const savedTodo = (id: number) =>
  queryOptions({ ...todoQuery(id), initialData: pinnedTodos[0] })
const savedOne = <T>(
  definition: () => QueryOptions<NonNullable<T>>,
  saved: NonNullable<T>,
): NonNullable<T> =>
  injectQueries(() => ({
    queries: [{ ...definition(), initialData: saved }],
  }))()[0].data()

expectTypeOf(savedEach(savedTodo)()[0].data()).toEqualTypeOf<Todo>()
expectTypeOf(savedOne(() => todoQuery(1), pinnedTodos[0])).toEqualTypeOf<Todo>()

// And with functions that take any data of its kind.
const labels = <T extends { id: number }>(
  definition: (id: number) => QueryOptions<T>,
): Signal<Array<QueryResult<string>>> =>
  injectQueries(() => ({
    queries: ids.map((id) => ({
      ...definition(id),
      enabled: ({ state }: { state: { data: { id: number } | undefined } }) =>
        !state.data,
      select: (data: { id: number }) => `#${data.id}`,
    })),
  }))

expectTypeOf(labels(todoQuery)()[0].data()).toEqualTypeOf<string | undefined>()

// Or over a definition with any key and error type.
const each = <T, E, K extends QueryKey>(
  definition: (id: number) => QueryOptions<T, E, T, K>,
): Signal<Array<QueryResult<T, E>>> =>
  injectQueries(() => ({ queries: ids.map((id) => definition(id)) }))

expectTypeOf(each(todoQuery)()[0].data()).toEqualTypeOf<Todo | undefined>()

// Or over the list itself.
const all = <
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TQueries extends ReadonlyArray<QueryOptions<any, any, any>>,
>(
  queries: () => TQueries,
) => injectQueries(() => ({ queries: queries() }))
const allResults = all(() => [userQuery(), todoQuery(1)] as const)

expectTypeOf(allResults()[0].data()).toEqualTypeOf<User | undefined>()
expectTypeOf(allResults()[1].data()).toEqualTypeOf<Todo | undefined>()

// Or take what injectQueries takes.
const injectAll = (...args: Parameters<typeof injectQueries>) =>
  injectQueries(...args)

injectAll(() => ({
  queries: [{ queryKey: ['user'], queryFn: () => http.get<User>('/api/user') }],
}))

// isSuccess() and isError()

// They narrow each result of the list, in a loop and in the condition of
// filter().
for (const todo of todos()) {
  if (todo.isSuccess()) {
    expectTypeOf(todo.data()).toEqualTypeOf<Todo>()
  } else if (todo.isError()) {
    expectTypeOf(todo.error()).toEqualTypeOf<Error>()
  }
}

expectTypeOf(
  todos()
    .filter((todo) => todo.isSuccess())
    .map((todo) => todo.data()),
).toEqualTypeOf<Todo[]>()

// Different queries in one list each keep their own data type.
const [firstUser, firstTodo] = allResults()

if (firstUser.isSuccess() && firstTodo.isSuccess()) {
  expectTypeOf(firstUser.data()).toEqualTypeOf<User>()
  expectTypeOf(firstTodo.data()).toEqualTypeOf<Todo>()
}

// And one condition goes over all of them.
expectTypeOf(
  allResults().some((result) => result.isError()),
).toEqualTypeOf<boolean>()
