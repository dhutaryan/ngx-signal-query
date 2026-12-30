import {
  Component,
  ErrorHandler,
  Injectable,
  inject,
  provideZonelessChangeDetection,
} from '@angular/core'
import { TestBed } from '@angular/core/testing'

import { withDefaultOptions } from '../features/with-default-options'
import { withHydration } from '../features/with-hydration'
import { withMutationCache } from '../features/with-mutation-cache'
import { withQueryCache } from '../features/with-query-cache'
import { injectQuery } from './inject-query'
import { provideQueryClient } from './provider'
import { QueryClient } from './query-client'
import { deferred } from './utils'

describe('provideQueryClient', () => {
  it('provides a QueryClient', () => {
    TestBed.configureTestingModule({ providers: [provideQueryClient()] })

    expect(TestBed.inject(QueryClient)).toBeInstanceOf(QueryClient)
  })

  it('accepts a feature without throwing', () => {
    expect(() =>
      provideQueryClient(withDefaultOptions({ queries: { staleTime: 1 } })),
    ).not.toThrow()
  })

  it('accepts every feature at once', () => {
    expect(() =>
      provideQueryClient(
        withDefaultOptions({}),
        withHydration(),
        withQueryCache({}),
        withMutationCache({}),
      ),
    ).not.toThrow()
  })

  it('throws when the same feature kind is registered more than once', () => {
    expect(() =>
      provideQueryClient(withDefaultOptions({}), withDefaultOptions({})),
    ).toThrowError(/registered more than once/)
  })

  // A test of an app's ErrorHandler sets rethrowApplicationErrors: false, or
  // the errors that Angular hands to the ErrorHandler would fail the test.
  // Angular then creates the ErrorHandler while it sets up change detection,
  // which PendingTasks needs too (see lazyPendingTasks).
  for (const zoneless of [false, true]) {
    it(`starts an app whose ErrorHandler injects the client, and waits for its fetches, in a test with rethrowApplicationErrors: false, ${zoneless ? 'without' : 'with'} zone.js`, async () => {
      @Injectable()
      class AppErrorHandler implements ErrorHandler {
        readonly client = inject(QueryClient)

        handleError(): void {}
      }

      const response = deferred<string>()

      @Component({
        template: `
          {{ todos.data() ?? 'Loading…' }}
        `,
      })
      class TodoList {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => response.promise,
        }))
      }

      TestBed.configureTestingModule({
        rethrowApplicationErrors: false,
        providers: [
          provideQueryClient(),
          { provide: ErrorHandler, useClass: AppErrorHandler },
          ...(zoneless ? [provideZonelessChangeDetection()] : []),
        ],
      })

      const fixture = TestBed.createComponent(TodoList)

      fixture.autoDetectChanges()
      setTimeout(() => response.resolve('Buy milk'), 20)
      await fixture.whenStable()

      expect(fixture.nativeElement.textContent.trim()).toBe('Buy milk')
    })
  }
})
