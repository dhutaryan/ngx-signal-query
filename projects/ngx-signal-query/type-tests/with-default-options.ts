// Type tests for withDefaultOptions: compiled by `pnpm test:types`, never run.
// The functions that take the query itself, such as staleTime's, are tested
// with each option in inject-query.ts.
import type { HttpErrorResponse } from '@angular/common/http'
import { expectTypeOf } from 'expect-type'
import {
  withDefaultOptions,
  type RetryDelayValue,
  type RetryValue,
} from 'ngx-signal-query'

// How long queries stay in the cache, and polling while the page is hidden.
withDefaultOptions({
  queries: { gcTime: 60_000, refetchIntervalInBackground: true },
})

// Defaults serve every query or mutation, so their retry and retryDelay get the
// error typed Error, the error type of one that names none...
withDefaultOptions({
  queries: {
    retry: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<Error>()

      return failureCount < 3
    },
    retryDelay: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<Error>()

      return failureCount * 1_000
    },
  },
  mutations: {
    retry: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<Error>()

      return failureCount < 1
    },
    retryDelay: (failureCount, error) => {
      expectTypeOf(error).toEqualTypeOf<Error>()

      return failureCount * 1_000
    },
  },
})

// ...and so do onError and onSettled. The hooks get the data, the variables and
// the context as unknown, whatever the mutation's types.
withDefaultOptions({
  mutations: {
    onSuccess: (data, variables, context) => {
      expectTypeOf(data).toBeUnknown()
      expectTypeOf(variables).toBeUnknown()
      expectTypeOf(context).toBeUnknown()
    },
    onError: (error, variables, context) => {
      expectTypeOf(error).toEqualTypeOf<Error>()
      expectTypeOf(variables).toBeUnknown()
      expectTypeOf(context).toBeUnknown()
    },
    onSettled: (data, error, variables, context) => {
      expectTypeOf(data).toBeUnknown()
      expectTypeOf(error).toEqualTypeOf<Error | null>()
      expectTypeOf(variables).toBeUnknown()
      expectTypeOf(context).toBeUnknown()
    },
  },
})

// So a function written for a query's or a mutation's own error type doesn't
// fit there.
const retryUnlessMissing: RetryValue<HttpErrorResponse> = (
  failureCount,
  error,
) => failureCount < 3 && error.status !== 404
const waitWhenThrottled: RetryDelayValue<HttpErrorResponse> = (
  failureCount,
  error,
) => (error.status === 429 ? 10_000 : failureCount * 1_000)

declare function showStatus(error: HttpErrorResponse | null): void

withDefaultOptions({
  queries: {
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    retry: retryUnlessMissing,
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    retryDelay: waitWhenThrottled,
  },
  mutations: {
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    retry: retryUnlessMissing,
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    retryDelay: waitWhenThrottled,
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    onError: (error: HttpErrorResponse) => showStatus(error),
    // @ts-expect-error -- it reads HttpErrorResponse; the defaults get an Error
    onSettled: (_data: unknown, error: HttpErrorResponse | null) =>
      showStatus(error),
  },
})
