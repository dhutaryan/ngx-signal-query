// Type tests for an app that declares its default error type on Register:
// compiled by `pnpm test:types` along with the other files in this folder,
// whose declarations merge with this one (see
// tsconfig.type-tests.register.json). Never run.
import type { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import {
  infiniteQueryOptions,
  injectInfiniteQuery,
  injectMutation,
  injectMutationState,
  injectQueries,
  injectQuery,
  mutationOptions,
  queryOptions,
  withDefaultOptions,
  withMutationCache,
  withQueryCache,
  type DefaultError,
  type DefaultedQueryOptions,
  type DefinedInfiniteQueryResult,
  type DefinedInitialDataInfiniteOptions,
  type DefinedInitialDataOptions,
  type DefinedQueryResult,
  type InfiniteData,
  type InfiniteQueryOptions,
  type InfiniteQueryResult,
  type InjectQueriesOptions,
  type MutateOptions,
  type MutationOptions,
  type MutationResult,
  type MutationSnapshot,
  type MutationState,
  type MutationStateOptions,
  type QueryBooleanOption,
  type QueryClient,
  type QueryKey,
  type QueryOptions,
  type QueryResult,
  type QuerySnapshot,
  type QueryState,
  type RefetchIntervalValue,
  type RefetchOnValue,
  type StaleTimeValue,
} from 'ngx-signal-query'

declare module 'ngx-signal-query' {
  interface Register {
    defaultError: HttpErrorResponse
  }
}

type Todo = { id: number; title: string; done: boolean }
type TodoPage = { todos: Todo[]; nextCursor: number | null }
// The error type of a query or a mutation that names its own.
type ApiError = { code: string; status: number }

declare const http: HttpClient
declare const client: QueryClient
declare const todo: Todo
declare const cachedTodos: Todo[]
declare const cachedPages: InfiniteData<TodoPage, number>

expectTypeOf<DefaultError>().toEqualTypeOf<HttpErrorResponse>()

// Queries

// A query that names no error type has the declared one. Its options hold no
// function that gets the error, such as retry: TypeScript would type such a
// function while it tries injectQuery's signature for a seeded query, and the
// query's error type would then come from the function, not from the default
// of the signature that the query uses.
const todos = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
}))

expectTypeOf(todos.error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(todos.failureReason()).toEqualTypeOf<HttpErrorResponse | null>()

// The functions that get the error have it too.
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3 && error.status >= 500
  },
  retryDelay: (_failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return error.status === 429 ? 10_000 : 1_000
  },
  refetchInterval: (query) => {
    expectTypeOf(query.state.error).toEqualTypeOf<HttpErrorResponse | null>()

    return query.state.error?.status === 503 ? 10_000 : false
  },
}))

// A query whose initialData always seeds it has the declared type too.
const seededTodos = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
}))

expectTypeOf(seededTodos.data()).toEqualTypeOf<Todo[]>()
expectTypeOf(seededTodos.error()).toEqualTypeOf<HttpErrorResponse | null>()

// And one with a select, seeded or not. Like the first query's, their options
// hold no function that gets the error.
const openCount = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (list) => list.filter((item) => !item.done).length,
}))
const seededCount = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  select: (list) => list.length,
}))

expectTypeOf(openCount.error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(seededCount.error()).toEqualTypeOf<HttpErrorResponse | null>()

// And each query of injectQueries.
const lists = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todos', 'done'],
      queryFn: () => http.get<Todo[]>('/api/todos?done=true'),
      retry: (failureCount, error) => {
        expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

        return failureCount < 3
      },
    },
  ],
}))

expectTypeOf(lists()[0].error()).toEqualTypeOf<HttpErrorResponse | null>()

const counts = injectQueries(() => ({
  queries: [
    {
      queryKey: ['todos', 'done'],
      queryFn: () => http.get<Todo[]>('/api/todos?done=true'),
      select: (list) => list.length,
    },
  ],
}))

expectTypeOf(counts()[0].error()).toEqualTypeOf<HttpErrorResponse | null>()

// Beside a query that names an error type of its own, too.
const different = injectQueries(() => ({
  queries: [
    queryOptions<Todo[], ApiError>({
      queryKey: ['todos'],
      queryFn: () => http.get<Todo[]>('/api/todos'),
    }),
    {
      queryKey: ['todos', 'count'],
      queryFn: () => http.get<number>('/api/todos/count'),
    },
  ],
}))

expectTypeOf(different()[0].error()).toEqualTypeOf<ApiError | null>()
expectTypeOf(different()[1].error()).toEqualTypeOf<HttpErrorResponse | null>()

// A type argument written out still wins: in the result, and for the
// functions that get the error.
const todosWithApiError = injectQuery<Todo[], ApiError>(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  placeholderData: (previousData, previousQuery) => {
    expectTypeOf(previousQuery?.state.error).toEqualTypeOf<
      ApiError | null | undefined
    >()

    return previousData
  },
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 3 && error.code !== 'not-found'
  },
  refetchOnMount: (query) => {
    expectTypeOf(query.state.error).toEqualTypeOf<ApiError | null>()

    return true
  },
  refetchOnReconnect: (query) => {
    expectTypeOf(query.state.error).toEqualTypeOf<ApiError | null>()

    return true
  },
}))

expectTypeOf(todosWithApiError.error()).toEqualTypeOf<ApiError | null>()
expectTypeOf(todosWithApiError.failureReason()).toEqualTypeOf<ApiError | null>()
expectTypeOf(todosWithApiError.refetch)
  .returns.resolves.toHaveProperty('error')
  .toEqualTypeOf<ApiError | null>()

// So does one written out for injectQueries.
const listsWithApiError = injectQueries<Todo[], ApiError>(() => ({
  queries: [
    {
      queryKey: ['todos', 'done'],
      queryFn: () => http.get<Todo[]>('/api/todos?done=true'),
      retry: (failureCount, error) => {
        expectTypeOf(error).toEqualTypeOf<ApiError>()

        return failureCount < 3
      },
    },
  ],
}))

expectTypeOf(listsWithApiError()[0].error()).toEqualTypeOf<ApiError | null>()

// And so does the error type that a function of the options is typed with.
const retriedWithApiError = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  retry: (failureCount: number, error: ApiError) =>
    failureCount < 3 && error.status >= 500,
}))

expectTypeOf(retriedWithApiError.error()).toEqualTypeOf<ApiError | null>()

// Definitions keep the declared type, with initialData or without.
const todoList = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
})
const seededTodoList = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
})

expectTypeOf(
  injectQuery(() => todoList).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectQuery(() => seededTodoList).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// So do those with a select.
const todoCount = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  select: (list) => list.length,
})
const seededTodoCount = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  select: (list) => list.length,
})

expectTypeOf(
  injectQuery(() => todoCount).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectQuery(() => seededTodoCount).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// A type argument written out wins in a definition too.
const seededTodoListWithApiError = queryOptions<Todo[], ApiError>({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: cachedTodos,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 3
  },
})

expectTypeOf(
  injectQuery(() => seededTodoListWithApiError).error(),
).toEqualTypeOf<ApiError | null>()

// Infinite queries

// An infinite query that names no error type has the declared one. Like the
// first query's above, its options hold no function that gets the error.
const pages = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
}))

expectTypeOf(pages.error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(pages.failureReason()).toEqualTypeOf<HttpErrorResponse | null>()

// One whose initialData always seeds it has the declared type too.
const seededPages = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: cachedPages,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
}))

expectTypeOf(seededPages.error()).toEqualTypeOf<HttpErrorResponse | null>()

// And one with a select, seeded or not.
const pageCount = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  select: (list) => list.pages.length,
}))
const seededPageCount = injectInfiniteQuery(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: cachedPages,
  select: (list) => list.pages.length,
}))

expectTypeOf(pageCount.error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(seededPageCount.error()).toEqualTypeOf<HttpErrorResponse | null>()

// A type argument written out still wins: in the result, in what
// fetchNextPage() and fetchPreviousPage() resolve with, and for retry.
const pagesWithApiError = injectInfiniteQuery<
  TodoPage,
  ApiError,
  QueryKey,
  number
>(() => ({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 3
  },
}))

expectTypeOf(pagesWithApiError.error()).toEqualTypeOf<ApiError | null>()
expectTypeOf(pagesWithApiError.failureReason()).toEqualTypeOf<ApiError | null>()
expectTypeOf(pagesWithApiError.fetchNextPage)
  .returns.resolves.toHaveProperty('error')
  .toEqualTypeOf<ApiError | null>()
expectTypeOf(pagesWithApiError.fetchPreviousPage)
  .returns.resolves.toHaveProperty('error')
  .toEqualTypeOf<ApiError | null>()

// Definitions keep the declared type too, with initialData or without.
const todoPages = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
})
const seededTodoPages = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: cachedPages,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 3
  },
})

expectTypeOf(
  injectInfiniteQuery(() => todoPages).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectInfiniteQuery(() => seededTodoPages).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// So do those with a select.
const todoPageCount = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  select: (list) => list.pages.length,
})
const seededTodoPageCount = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: cachedPages,
  select: (list) => list.pages.length,
})

expectTypeOf(
  injectInfiniteQuery(() => todoPageCount).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectInfiniteQuery(() => seededTodoPageCount).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// A type argument written out wins in a definition too.
const todoPagesWithApiError = infiniteQueryOptions<
  TodoPage,
  ApiError,
  QueryKey,
  number
>({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 3
  },
})
const seededTodoPagesWithApiError = infiniteQueryOptions<
  TodoPage,
  ApiError,
  QueryKey,
  number
>({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: cachedPages,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 3
  },
})

expectTypeOf(
  injectInfiniteQuery(() => todoPagesWithApiError).error(),
).toEqualTypeOf<ApiError | null>()
expectTypeOf(
  injectInfiniteQuery(() => seededTodoPagesWithApiError).error(),
).toEqualTypeOf<ApiError | null>()

// Mutations

// A mutation that names no error type has the declared one: in error() and
// failureReason(), and for retry and the hooks, its own and those of a call.
const save = injectMutation(() => ({
  mutationFn: (changed: Todo) =>
    http.put<Todo>(`/api/todos/${changed.id}`, changed),
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 1 && error.status === 503
  },
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
  },
  onSettled: (_data, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse | null>()
  },
}))

expectTypeOf(save.error()).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(save.failureReason()).toEqualTypeOf<HttpErrorResponse | null>()

save.mutate(todo, {
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
  },
  onSettled: (_data, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse | null>()
  },
})

// Definitions keep the declared type too, with a mutationKey or without one.
const saveTodo = mutationOptions({
  mutationFn: (changed: Todo) =>
    http.put<Todo>(`/api/todos/${changed.id}`, changed),
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
  },
})
const saveTodoByKey = mutationOptions({
  mutationKey: ['todos', 'save'],
  mutationFn: (changed: Todo) =>
    http.put<Todo>(`/api/todos/${changed.id}`, changed),
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
  },
})

expectTypeOf(
  injectMutation(() => saveTodo).error(),
).toEqualTypeOf<HttpErrorResponse | null>()
expectTypeOf(
  injectMutation(() => saveTodoByKey).error(),
).toEqualTypeOf<HttpErrorResponse | null>()

// A type argument written out still wins: in the result, and for retry and
// the hooks, its own and those of a call.
const saveWithApiError = injectMutation<Todo, ApiError, Todo>(() => ({
  mutationFn: (changed) => http.put<Todo>(`/api/todos/${changed.id}`, changed),
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return failureCount < 1
  },
  retryDelay: (_failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()

    return 1_000
  },
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()
  },
  onSettled: (_data, error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError | null>()
  },
}))

expectTypeOf(saveWithApiError.error()).toEqualTypeOf<ApiError | null>()
expectTypeOf(saveWithApiError.failureReason()).toEqualTypeOf<ApiError | null>()

saveWithApiError.mutateAsync(todo, {
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()
  },
})

// So do the hooks of a call that leaves the variables out.
const refreshWithApiError = injectMutation<Todo[], ApiError>(() => ({
  mutationFn: () => http.post<Todo[]>('/api/todos/refresh', null),
}))

refreshWithApiError.mutate(undefined, {
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()
  },
})

// So does one written out for a definition, with a mutationKey or without one.
const saveTodoWithApiError = mutationOptions<Todo, ApiError, Todo>({
  mutationFn: (changed) => http.put<Todo>(`/api/todos/${changed.id}`, changed),
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()
  },
})
const saveTodoByKeyWithApiError = mutationOptions<Todo, ApiError, Todo>({
  mutationKey: ['todos', 'save'],
  mutationFn: (changed) => http.put<Todo>(`/api/todos/${changed.id}`, changed),
  onError: (error) => {
    expectTypeOf(error).toEqualTypeOf<ApiError>()
  },
})

expectTypeOf(
  injectMutation(() => saveTodoWithApiError).error(),
).toEqualTypeOf<ApiError | null>()
expectTypeOf(
  injectMutation(() => saveTodoByKeyWithApiError).error(),
).toEqualTypeOf<ApiError | null>()

// The client

// A query that the client fetches has the declared type when it names none.
client.query({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 1
  },
})
client.infiniteQuery({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  retry: (failureCount, error) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

    return failureCount < 1
  },
})
client.fetchQuery(['todos'], () => http.get<Todo[]>('/api/todos'), {
  staleTime: (query) => {
    expectTypeOf(query.state.error).toEqualTypeOf<HttpErrorResponse | null>()

    return 60_000
  },
})

// The state that getQueryState() reads has the declared type too.
expectTypeOf(client.getQueryState(todoList.queryKey)?.error).toEqualTypeOf<
  HttpErrorResponse | null | undefined
>()

// Defaults and the app's callbacks

// They serve every query and mutation, so they get the declared type: the
// error type of one that names none.
withDefaultOptions({
  queries: {
    staleTime: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, HttpErrorResponse>
      >()

      return 60_000
    },
    retry: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

      return failureCount < 3
    },
    retryDelay: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

      return failureCount * 1_000
    },
    refetchOnWindowFocus: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, HttpErrorResponse>
      >()

      return true
    },
    refetchOnReconnect: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, HttpErrorResponse>
      >()

      return true
    },
    refetchOnMount: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, HttpErrorResponse>
      >()

      return true
    },
    retryOnMount: (query) => {
      expectTypeOf(query).toEqualTypeOf<
        QuerySnapshot<unknown, HttpErrorResponse>
      >()

      return true
    },
  },
  mutations: {
    retry: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

      return failureCount < 1
    },
    retryDelay: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()

      return failureCount * 1_000
    },
    onError: (error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
    },
    onSettled: (_data, error) => {
      expectTypeOf(error).toEqualTypeOf<HttpErrorResponse | null>()
    },
  },
})

withQueryCache({
  onSuccess: (_data, query) => {
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<unknown, HttpErrorResponse>
    >()
  },
  onError: (error, query) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<unknown, HttpErrorResponse>
    >()
  },
  onSettled: (_data, error, query) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse | null>()
    expectTypeOf(query).toEqualTypeOf<
      QuerySnapshot<unknown, HttpErrorResponse>
    >()
  },
})

// The query that an event holds has the declared type too.
client.queryEvents.subscribe((event) => {
  expectTypeOf(event.query).toEqualTypeOf<
    QuerySnapshot<unknown, HttpErrorResponse>
  >()
})

withMutationCache({
  onMutate: (_variables, mutation) => {
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, HttpErrorResponse>
    >()
  },
  onSuccess: (_data, _variables, _context, mutation) => {
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, HttpErrorResponse>
    >()
  },
  onError: (error, _variables, _context, mutation) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse>()
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, HttpErrorResponse>
    >()
  },
  onSettled: (_data, error, _variables, _context, mutation) => {
    expectTypeOf(error).toEqualTypeOf<HttpErrorResponse | null>()
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, HttpErrorResponse>
    >()
  },
})

// The run that an event holds has the declared type too.
client.mutationEvents.subscribe((event) => {
  expectTypeOf(event.mutation).toEqualTypeOf<
    MutationSnapshot<unknown, HttpErrorResponse>
  >()
})

// So does one that injectMutationState lists, in its state and in the snapshot
// that select gets.
expectTypeOf(injectMutationState()()[0]).toEqualTypeOf<
  Readonly<MutationState<unknown, HttpErrorResponse>>
>()

injectMutationState(() => ({
  select: (mutation) => {
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, HttpErrorResponse>
    >()

    return mutation.state.error?.status
  },
}))

// Types

// Each of these types, with its error type left out, has the declared one.
expectTypeOf<QueryState>().toEqualTypeOf<
  QueryState<unknown, HttpErrorResponse>
>()
expectTypeOf<QuerySnapshot>().toEqualTypeOf<
  QuerySnapshot<unknown, HttpErrorResponse>
>()
expectTypeOf<QueryOptions>().toEqualTypeOf<
  QueryOptions<unknown, HttpErrorResponse>
>()
expectTypeOf<DefinedInitialDataOptions>().toEqualTypeOf<
  DefinedInitialDataOptions<unknown, HttpErrorResponse>
>()
expectTypeOf<DefaultedQueryOptions<Todo>>().toEqualTypeOf<
  DefaultedQueryOptions<Todo, HttpErrorResponse>
>()
expectTypeOf<QueryResult>().toEqualTypeOf<
  QueryResult<unknown, HttpErrorResponse>
>()
expectTypeOf<DefinedQueryResult>().toEqualTypeOf<
  DefinedQueryResult<unknown, HttpErrorResponse>
>()
expectTypeOf<InjectQueriesOptions<Todo>>().toEqualTypeOf<
  InjectQueriesOptions<Todo, HttpErrorResponse>
>()
expectTypeOf<InfiniteQueryOptions>().toEqualTypeOf<
  InfiniteQueryOptions<unknown, HttpErrorResponse>
>()
expectTypeOf<DefinedInitialDataInfiniteOptions<TodoPage>>().toEqualTypeOf<
  DefinedInitialDataInfiniteOptions<TodoPage, HttpErrorResponse>
>()
expectTypeOf<InfiniteQueryResult>().toEqualTypeOf<
  InfiniteQueryResult<InfiniteData<unknown>, HttpErrorResponse>
>()
expectTypeOf<DefinedInfiniteQueryResult>().toEqualTypeOf<
  DefinedInfiniteQueryResult<InfiniteData<unknown>, HttpErrorResponse>
>()
expectTypeOf<StaleTimeValue>().toEqualTypeOf<
  StaleTimeValue<unknown, HttpErrorResponse>
>()
expectTypeOf<RefetchIntervalValue>().toEqualTypeOf<
  RefetchIntervalValue<unknown, HttpErrorResponse>
>()
expectTypeOf<RefetchOnValue>().toEqualTypeOf<
  RefetchOnValue<unknown, HttpErrorResponse>
>()
expectTypeOf<QueryBooleanOption>().toEqualTypeOf<
  QueryBooleanOption<unknown, HttpErrorResponse>
>()
expectTypeOf<MutationOptions>().toEqualTypeOf<
  MutationOptions<unknown, HttpErrorResponse>
>()
expectTypeOf<MutateOptions>().toEqualTypeOf<
  MutateOptions<unknown, HttpErrorResponse>
>()
expectTypeOf<MutationResult>().toEqualTypeOf<
  MutationResult<unknown, HttpErrorResponse>
>()
expectTypeOf<MutationState>().toEqualTypeOf<
  MutationState<unknown, HttpErrorResponse>
>()
expectTypeOf<MutationSnapshot>().toEqualTypeOf<
  MutationSnapshot<unknown, HttpErrorResponse>
>()
expectTypeOf<MutationStateOptions>().toEqualTypeOf<
  MutationStateOptions<
    Readonly<MutationState<unknown, HttpErrorResponse>>,
    MutationSnapshot<unknown, HttpErrorResponse>
  >
>()
