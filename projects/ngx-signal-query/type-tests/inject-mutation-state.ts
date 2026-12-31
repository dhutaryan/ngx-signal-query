// Type tests for injectMutationState: compiled by `pnpm test:types`, never
// run.
import type { HttpClient } from '@angular/common/http'
import { type Injector, type Signal, signal } from '@angular/core'
import { expectTypeOf } from 'expect-type'
import {
  injectMutationState,
  mutationOptions,
  type MutationKey,
  type MutationSnapshot,
  type MutationState,
  type MutationStateOptions,
  type MutationStatus,
} from 'ngx-signal-query'

type Todo = { id: number; title: string }
// The error type of a mutation that names its own.
type ApiError = { code: string; status: number }

declare const http: HttpClient
declare const injector: Injector

const todoId = signal(1)

// A run's state has these fields and no others.
expectTypeOf<MutationState<Todo, ApiError, number, Todo[]>>().toEqualTypeOf<{
  status: MutationStatus
  isPaused: boolean
  data: Todo | undefined
  error: ApiError | null
  variables: number | undefined
  context: Todo[] | undefined
  failureCount: number
  failureReason: ApiError | null
  submittedAt: number
}>()

// Without select, each item is a run's state, read-only like the one a cache
// callback gets. The filters can match any mutation, so the data, the variables
// and the context are unknown, and the error is an Error, the error type of a
// mutation that names none.
type AnyState = Readonly<MutationState<unknown, Error, unknown, unknown>>

expectTypeOf(injectMutationState()).toEqualTypeOf<Signal<AnyState[]>>()
expectTypeOf(injectMutationState(undefined, { injector })).toEqualTypeOf<
  Signal<AnyState[]>
>()
expectTypeOf(
  injectMutationState(() => ({ filters: { status: 'pending' } }), {
    injector,
  }),
).toEqualTypeOf<Signal<AnyState[]>>()

// @ts-expect-error -- an item is the run's own state, which can't be changed
injectMutationState()()[0].status = 'idle'

// The error is typed, so a list of the runs that failed can say why.
const failed = injectMutationState(() => ({ filters: { status: 'error' } }))

expectTypeOf(failed().map((run) => run.error?.message)).toEqualTypeOf<
  Array<string | undefined>
>()
expectTypeOf(failed()[0].failureReason).toEqualTypeOf<Error | null>()

// select gets the run the way the cache callbacks get it: its state, meta
// and key.
injectMutationState(() => ({
  select: (mutation) => {
    expectTypeOf(mutation).toEqualTypeOf<
      MutationSnapshot<unknown, Error, unknown, unknown>
    >()
    expectTypeOf(mutation.mutationKey).toEqualTypeOf<MutationKey | undefined>()

    return mutation.state.submittedAt
  },
}))

// Each item is what select returns. The variables are unknown there, so select
// says what it expects.
expectTypeOf(
  injectMutationState(() => ({
    filters: { mutationKey: ['todos', 'delete'], status: 'pending' },
    select: (mutation) => mutation.state.variables as number,
  })),
).toEqualTypeOf<Signal<number[]>>()

// Without that, an item is unknown.
expectTypeOf(
  injectMutationState(() => ({
    select: (mutation) => mutation.state.variables,
  })),
).toEqualTypeOf<Signal<unknown[]>>()

injectMutationState(() => ({
  // @ts-expect-error -- variables are unknown until select says what they are
  select: (mutation): number => mutation.state.variables,
}))

// Or select's parameter gives the types of the runs that the filters match.
expectTypeOf(
  injectMutationState(() => ({
    select: (mutation: MutationSnapshot<void, Error, number>) =>
      mutation.state.variables,
  })),
).toEqualTypeOf<Signal<Array<number | undefined>>>()

// It may name any error type, not only an Error.
expectTypeOf(
  injectMutationState(() => ({
    select: (mutation: MutationSnapshot<void, ApiError, number>) =>
      mutation.state.error?.code,
  })),
).toEqualTypeOf<Signal<Array<string | undefined>>>()

// It may also take more than a run, like a helper that has a label for no run.
declare function labelOf(
  run: MutationSnapshot<Todo, ApiError, Todo> | undefined,
): string

expectTypeOf(injectMutationState(() => ({ select: labelOf }))).toEqualTypeOf<
  Signal<string[]>
>()

// @ts-expect-error -- select gets a run's snapshot, not just any object
injectMutationState(() => ({
  select: (mutation: { id: number }) => mutation.id,
}))

// Without select, a type argument says what the states are. Readonly keeps
// them read-only, like the default.
expectTypeOf(
  injectMutationState<Readonly<MutationState<Todo, Error, Todo, unknown>>>(
    () => ({ filters: { mutationKey: ['todos', 'update'] } }),
  ),
).toEqualTypeOf<
  Signal<Array<Readonly<MutationState<Todo, Error, Todo, unknown>>>>
>()

// The filters take a status, unlike injectIsMutating's, and can read a
// signal or an input.
injectMutationState(() => ({
  filters: {
    mutationKey: ['todos', 'delete', todoId()],
    exact: true,
    status: 'error',
  },
}))

// A definition's key goes into the filters.
const remove = mutationOptions({
  mutationKey: ['todos', 'delete'],
  mutationFn: (id: number) => http.delete<void>(`/api/todos/${id}`),
})

injectMutationState(() => ({
  filters: { mutationKey: remove.mutationKey, status: 'pending' },
  select: (mutation) => mutation.state.variables as number,
}))

// The options have a type of their own, for code that builds them.
const deleting: MutationStateOptions<number> = {
  filters: { mutationKey: ['todos', 'delete'], status: 'pending' },
  select: (mutation) => mutation.state.variables as number,
}

expectTypeOf(injectMutationState(() => deleting)).toEqualTypeOf<
  Signal<number[]>
>()

// Their second type argument is what select's parameter would be: a snapshot
// with the types of the runs, any error type included.
const codes: MutationStateOptions<
  string | undefined,
  MutationSnapshot<void, ApiError, number>
> = { select: (mutation) => mutation.state.error?.code }

expectTypeOf(injectMutationState(() => codes)).toEqualTypeOf<
  Signal<Array<string | undefined>>
>()

// Without type arguments, they list the states.
const pending: MutationStateOptions = { filters: { status: 'pending' } }

expectTypeOf(injectMutationState(() => pending)).toEqualTypeOf<
  Signal<AnyState[]>
>()

// @ts-expect-error -- the options are a function
injectMutationState({ filters: { status: 'pending' } })

// @ts-expect-error -- a key is an array
injectMutationState(() => ({ filters: { mutationKey: 'todos' } }))

// @ts-expect-error -- there's no such status
injectMutationState(() => ({ filters: { status: 'done' } }))
