// Type tests for an app that declares its default error type as unknown on
// Register, so that every place checks what an error is before it reads it:
// compiled by `pnpm test:types` on their own (see
// tsconfig.type-tests.register-unknown.json), since the declaration changes the
// types of every file compiled with it. Never run.
import { HttpErrorResponse, type HttpClient } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import { injectQuery, type DefaultError } from 'ngx-signal-query'

declare module 'ngx-signal-query' {
  interface Register {
    defaultError: unknown
  }
}

type Todo = { id: number; title: string; done: boolean }

declare const http: HttpClient

expectTypeOf<DefaultError>().toBeUnknown()

// A query that names no error type has an unknown one, in its result and for
// its functions.
const todos = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => http.get<Todo[]>('/api/todos'),
  retry: (failureCount, error) => {
    expectTypeOf(error).toBeUnknown()

    return (
      failureCount < 3 &&
      !(error instanceof HttpErrorResponse && error.status === 404)
    )
  },
}))

expectTypeOf(todos.error()).toBeUnknown()
