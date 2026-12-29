// Type tests for templates: compiled by `pnpm test:types` with Angular's
// compiler (see tsconfig.type-tests.templates.json), never run. The specs can't
// check them: Karma compiles their templates without checking the types.
import type { HttpClient } from '@angular/common/http'
import { Component, input } from '@angular/core'
import {
  injectInfiniteQuery,
  injectMutation,
  injectQueries,
  injectQuery,
  type QueryResult,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }
type TodoPage = { todos: Todo[]; nextCursor: number | null }

declare const http: HttpClient

// Status checks

// They narrow a query in a chain, each result of a list in a loop, and a
// mutation in an event binding too. An infinite list has its pages in the last
// else of a chain.
@Component({
  selector: 'app-todos',
  template: `
    @if (todos.isSuccess()) {
      <p>{{ todos.data().length }} todos</p>
    } @else if (todos.isError()) {
      <p>{{ todos.error().message }}</p>
    }

    @for (todo of favorites(); track todo) {
      @if (todo.isSuccess()) {
        <p>{{ todo.data().title }}</p>
      } @else if (todo.isError()) {
        <p>{{ todo.error().message }}</p>
      }
    }

    @if (addTodo.isPending()) {
      <p>{{ addTodo.variables().title }}</p>
    } @else if (addTodo.isError()) {
      <button (click)="addTodo.mutate(addTodo.variables())">Retry</button>
    }

    @if (pages.isPending()) {
      <p>Loading…</p>
    } @else if (pages.isError()) {
      <p>{{ pages.error().message }}</p>
    } @else {
      @for (page of pages.data().pages; track $index) {
        <p>{{ page.todos.length }}</p>
      }
    }
  `,
})
export class TodosComponent {
  readonly todos = injectQuery(() => ({
    queryKey: ['todos'],
    queryFn: () => http.get<Todo[]>('/api/todos'),
  }))

  readonly favorites = injectQueries(() => ({
    queries: [1, 2].map((id) => ({
      queryKey: ['todo', id],
      queryFn: () => http.get<Todo>(`/api/todos/${id}`),
    })),
  }))

  readonly addTodo = injectMutation(() => ({
    mutationFn: (todo: { title: string }) =>
      http.post<Todo>('/api/todos', todo),
  }))

  readonly pages = injectInfiniteQuery(() => ({
    queryKey: ['todos', 'infinite'],
    queryFn: ({ pageParam }) =>
      http.get<TodoPage>(`/api/todos?cursor=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  }))
}

// A result that a component takes as an input narrows once it's in a variable:
// each query() is a call of its own.
@Component({
  selector: 'app-todo-count',
  template: `
    @let todos = query();

    @if (todos.isSuccess()) {
      <p>{{ todos.data().length }}</p>
    }
  `,
})
export class TodoCountComponent {
  readonly query = input.required<QueryResult<Todo[]>>()
}
