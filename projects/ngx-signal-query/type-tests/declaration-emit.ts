// Type tests for declaration files: compiled by `pnpm test:types` with
// `declaration: true`, never run. A library that exports query definitions,
// such as an Angular library built with ng-packagr, emits declaration files
// for them, and each type they use has to be one those files can name: an
// error here (TS4023) means a library like that doesn't build.
import { HttpClient } from '@angular/common/http'
import { inject, Injectable } from '@angular/core'
import {
  infiniteQueryOptions,
  injectInfiniteQuery,
  injectMutation,
  injectQueries,
  injectQuery,
  mutationOptions,
  queryOptions,
  type QueryOptions,
} from 'ngx-signal-query'

export type Todo = { id: number; title: string }
export type TodoPage = { todos: Todo[]; nextCursor: number | null }

declare const http: HttpClient

// A definition, with its key as written or `as const`.
export const todos = queryOptions({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
})
export const todo = (id: number) =>
  queryOptions({
    queryKey: ['todo', id] as const,
    queryFn: () => http.get<Todo>(`/api/todos/${id}`),
  })

// An infinite list's.
export const todoPages = infiniteQueryOptions({
  queryKey: ['todos', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
})

// A key on its own, and a definition with an option changed.
export const todosKey = todos.queryKey
export const freshTodos = { ...todos, staleTime: 60_000 }

// Definitions with a select.
export const todoCount = queryOptions({
  ...todos,
  select: (list) => list.length,
})
export const todoPageCount = infiniteQueryOptions({
  ...todoPages,
  select: ({ pages }) => pages.length,
})

// A mutation's definition with its key, whose type names MutationKey.
export const updateTodo = mutationOptions({
  mutationKey: ['todos', 'update'],
  mutationFn: (todo: Todo) => http.put<Todo>(`/api/todos/${todo.id}`, todo),
})

// A service whose methods return definitions, as the docs keep queries.
@Injectable({ providedIn: 'root' })
export class TodoQueries {
  readonly #http = inject(HttpClient)

  detail(id: number) {
    return queryOptions({
      queryKey: ['todos', 'detail', id],
      queryFn: () => this.#http.get<Todo>(`/api/todos/${id}`),
    })
  }
}

// Definitions with a seed that's always there, and a component's queries
// made of them.
export const savedTodos = queryOptions({
  queryKey: ['todos', 'saved'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  initialData: [],
})
export const savedTodoPages = infiniteQueryOptions({
  queryKey: ['todos', 'saved', 'infinite'],
  queryFn: ({ pageParam }) =>
    http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor,
  initialData: { pages: [], pageParams: [] },
})

export class SavedTodosComponent {
  readonly todos = injectQuery(() => savedTodos)
  readonly pages = injectInfiniteQuery(() => savedTodoPages)
}

// And a component's queries that select.
export class TodoCountComponent {
  readonly count = injectQuery(() => todoCount)
  readonly pageCount = injectInfiniteQuery(() => todoPageCount)
}

// And a store that hands out status checks, each under a name of its own.
export class TodoStore {
  readonly loaded = injectQuery(() => todos).isSuccess
  readonly failed = injectQuery(() => todos).isError
  readonly pagesPending = injectInfiniteQuery(() => todoPages).isPending
  readonly saving = injectMutation(() => updateTodo).isPending
}

// And a component's list of different queries.
export class DashboardComponent {
  readonly page = injectQueries(() => ({
    queries: [savedTodos, todoCount, ...[1, 2].map(todo)],
  }))
}

// And a function over the data type of the queries in such a list. Their types
// stay short: written out in full, they'd be too long for a declaration file
// (TS7056).
export const injectSeeded = <T>(queries: () => QueryOptions<T>, seed: T) =>
  injectQueries(() => ({
    queries: [
      { ...queries(), initialData: seed },
      { ...queries(), initialData: seed },
      { ...queries(), initialData: seed },
    ],
  }))
