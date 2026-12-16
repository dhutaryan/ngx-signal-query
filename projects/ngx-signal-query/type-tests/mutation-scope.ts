// Type tests for a mutation's scope, and for the field that shows a run
// waiting in it: compiled by `pnpm test:types`, never run.
import type { HttpClient } from '@angular/common/http'
import { type Signal, signal } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  injectMutation,
  injectMutationState,
  mutationOptions,
  withMutationCache,
  type MutationResult,
  type MutationScope,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }

declare const http: HttpClient

const todoId = signal(1)

// The scope

// A scope names its queue with a string.
expectTypeOf<MutationScope>().toEqualTypeOf<{ id: string }>()

// A mutation written inline takes one, with a signal in it, such as an
// input. It changes none of the types inferred from the other options.
const rename = injectMutation(() => ({
  mutationFn: ({ id, title }: Todo) =>
    http.patch<Todo>(`/api/todos/${id}`, { title }),
  scope: { id: `todo-${todoId()}` },
  onMutate: (todo) => ({ previous: todo.title }),
}))

expectTypeOf(rename).toEqualTypeOf<
  MutationResult<Todo, Error, Todo, { previous: string }>
>()

// So does a definition, with a key or without one, and it can be read back.
const save = mutationOptions({
  mutationFn: (todo: Todo) => http.put<Todo>(`/api/todos/${todo.id}`, todo),
  scope: { id: 'todos' },
  onMutate: (todo) => ({ previous: todo.title }),
  onError: (_error, todo, context) => {
    expectTypeOf(todo).toEqualTypeOf<Todo>()
    expectTypeOf(context).toEqualTypeOf<{ previous: string } | undefined>()
  },
})
const saveWithKey = mutationOptions({
  mutationKey: ['todos', 'update'],
  mutationFn: (todo: Todo) => http.put<Todo>(`/api/todos/${todo.id}`, todo),
  scope: { id: 'todos' },
})

expectTypeOf(save.scope).toEqualTypeOf<MutationScope | undefined>()
expectTypeOf(saveWithKey.scope).toEqualTypeOf<MutationScope | undefined>()

// A component uses a definition as it is, or adds a scope of its own to it.
injectMutation(() => save)
injectMutation(() => ({ ...save, scope: { id: `todo-${todoId()}` } }))

// A scope that may be undefined is fine: such a run doesn't wait.
declare const maybeScope: MutationScope | undefined

injectMutation(() => ({ ...save, scope: maybeScope }))

injectMutation(() => ({
  mutationFn: (title: string) => http.post<Todo>('/api/todos', { title }),
  // @ts-expect-error -- a scope is an object with an id, not the id itself
  scope: 'todos',
}))

injectMutation(() => ({
  mutationFn: (title: string) => http.post<Todo>('/api/todos', { title }),
  // @ts-expect-error -- the id is a string
  scope: { id: todoId() },
}))

// A run that waits

// The mutation's result tells whether its latest run waits, with a signal.
expectTypeOf(rename.isPaused).toEqualTypeOf<Signal<boolean>>()

// So does the state of each run, as injectMutationState lists it and as the
// cache callbacks get it.
expectTypeOf(
  injectMutationState(() => ({
    select: (mutation) => mutation.state.isPaused,
  })),
).toEqualTypeOf<Signal<boolean[]>>()

withMutationCache({
  onMutate: (_variables, mutation) => {
    expectTypeOf(mutation.state.isPaused).toEqualTypeOf<boolean>()
  },
})
