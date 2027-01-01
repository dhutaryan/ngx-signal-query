import {
  Component,
  DestroyRef,
  EnvironmentInjector,
  NgZone,
  PLATFORM_ID,
  createComponent,
  createEnvironmentInjector,
  effect,
  inject,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core'
import {
  type ComponentFixture,
  fakeAsync,
  flush,
  flushMicrotasks,
  TestBed,
  tick,
} from '@angular/core/testing'
import { createApplication } from '@angular/platform-browser'
import { config as rxjsConfig, Observable, of, Subject, throwError } from 'rxjs'

import { mountHost } from '../../spec-helpers/host'
import {
  type List,
  type Page,
  listOptions,
  server,
  threePages,
} from '../../spec-helpers/list-server'
import { noRetry } from '../../spec-helpers/mutation'
import {
  goOfflineAndBack,
  leaveAndComeBack,
} from '../../spec-helpers/page-events'
import { settled } from '../../spec-helpers/promises'
import { appIsStable } from '../../spec-helpers/stability'
import { withDefaultOptions } from '../features/with-default-options'
import { CancelledError } from './cancelled-error'
import { injectInfiniteQuery } from './inject-infinite-query'
import { injectMutation } from './inject-mutation'
import { injectQuery } from './inject-query'
import type { MutationCacheNotifyEvent } from './mutation-cache'
import { provideQueryClient } from './provider'
import type { QueryCacheNotifyEvent } from './query-cache'
import { QueryClient } from './query-client'
import { queryOptions } from './query-options'
import type {
  InfiniteQueryFunctionContext,
  QueryFunctionContext,
  QueryKey,
} from './types'
import { deferred } from './utils'

// Runs `body` in an effect of a mounted component, the way an app calls the
// client from one. Returns the fixture (detectChanges() flushes the effect
// after a change) and how many times the effect has run. An effect that keeps
// re-running itself is stopped after 20 runs, so a spec fails on its
// expectations rather than on change detection giving up (NG0103).
function inEffect(body: () => void): {
  fixture: ComponentFixture<unknown>
  runs: () => number
} {
  let runs = 0

  @Component({ template: '' })
  class Host {
    constructor() {
      effect(() => {
        runs++

        if (runs > 20) return

        body()
      })
    }
  }

  const fixture = TestBed.createComponent(Host)

  fixture.detectChanges()

  return { fixture, runs: () => runs }
}

describe('QueryClient', () => {
  let client: QueryClient

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideQueryClient()],
    })
    client = TestBed.inject(QueryClient)
  })

  describe('defaultQueryOptions', () => {
    it('applies built-in defaults', () => {
      const defaulted = client.defaultQueryOptions({
        queryKey: ['a'],
        queryFn: () => of(1),
      })

      expect(defaulted.staleTime).toBe(0)
      expect(defaulted.gcTime).toBe(5 * 60_000)
      expect(defaulted.retry).toBe(3)
      expect(typeof defaulted.retryDelay).toBe('function')
      expect(defaulted.refetchOnWindowFocus).toBe(true)
      expect(defaulted.refetchOnReconnect).toBe(true)
      expect(defaulted.refetchOnMount).toBe(true)
      expect(defaulted.retryOnMount).toBe(true)
      expect(defaulted.refetchIntervalInBackground).toBe(false)
    })

    it('keeps explicitly provided options', () => {
      const retryOnMount = (): boolean => false
      const defaulted = client.defaultQueryOptions({
        queryKey: ['a'],
        queryFn: () => of(1),
        staleTime: 5000,
        gcTime: 1000,
        retry: 1,
        refetchOnWindowFocus: 'always',
        refetchOnReconnect: false,
        refetchOnMount: 'always',
        retryOnMount,
        refetchIntervalInBackground: true,
      })

      expect(defaulted.staleTime).toBe(5000)
      expect(defaulted.gcTime).toBe(1000)
      expect(defaulted.retry).toBe(1)
      expect(defaulted.refetchOnWindowFocus).toBe('always')
      expect(defaulted.refetchOnReconnect).toBe(false)
      expect(defaulted.refetchOnMount).toBe('always')
      // A function is asked later, with the query.
      expect(defaulted.retryOnMount).toBe(retryOnMount)
      expect(defaulted.refetchIntervalInBackground).toBe(true)
    })

    describe('on the server', () => {
      beforeEach(() => {
        TestBed.resetTestingModule()
        TestBed.configureTestingModule({
          providers: [
            provideQueryClient(
              withDefaultOptions({ queries: { gcTime: 60_000 } }),
            ),
            { provide: PLATFORM_ID, useValue: 'server' },
          ],
        })
        client = TestBed.inject(QueryClient)
      })

      it('gives every query gcTime Infinity, whatever the query or the app asks for', () => {
        const asked = client.defaultQueryOptions({
          queryKey: ['a'],
          queryFn: () => of(1),
          gcTime: 1000,
        })
        const configured = client.defaultQueryOptions({
          queryKey: ['b'],
          queryFn: () => of(1),
        })

        expect(asked.gcTime).toBe(Infinity)
        expect(configured.gcTime).toBe(Infinity)
      })

      it('turns polling off, whatever the query asks for', () => {
        const asNumber = client.defaultQueryOptions({
          queryKey: ['a'],
          queryFn: () => of(1),
          refetchInterval: 100,
        })
        const asFunction = client.defaultQueryOptions({
          queryKey: ['b'],
          queryFn: () => of(1),
          refetchInterval: () => 100,
        })

        expect(asNumber.refetchInterval).toBe(false)
        expect(asFunction.refetchInterval).toBe(false)
      })

      it("doesn't retry unless the query asks", () => {
        const unasked = client.defaultQueryOptions({
          queryKey: ['a'],
          queryFn: () => of(1),
        })
        const asked = client.defaultQueryOptions({
          queryKey: ['b'],
          queryFn: () => of(1),
          retry: 2,
        })

        expect(unasked.retry).toBe(0)
        expect(asked.retry).toBe(2)
      })
    })
  })

  describe('with configured default options', () => {
    beforeEach(() => {
      TestBed.resetTestingModule()
      TestBed.configureTestingModule({
        providers: [
          provideQueryClient(
            withDefaultOptions({
              queries: {
                staleTime: 1234,
                gcTime: 60_000,
                retry: 5,
                retryDelay: 100,
                refetchOnWindowFocus: false,
                refetchOnReconnect: false,
                refetchOnMount: false,
                retryOnMount: false,
                refetchIntervalInBackground: true,
              },
            }),
          ),
        ],
      })
      client = TestBed.inject(QueryClient)
    })

    it('falls back to the configured defaults', () => {
      const defaulted = client.defaultQueryOptions({
        queryKey: ['a'],
        queryFn: () => of(1),
      })

      expect(defaulted.staleTime).toBe(1234)
      expect(defaulted.gcTime).toBe(60_000)
      expect(defaulted.retry).toBe(5)
      expect(defaulted.refetchOnWindowFocus).toBe(false)
      expect(defaulted.refetchOnReconnect).toBe(false)
      expect(defaulted.refetchOnMount).toBe(false)
      expect(defaulted.retryOnMount).toBe(false)
      expect(defaulted.refetchIntervalInBackground).toBe(true)
    })

    it('lets per-query options override the configured defaults', () => {
      const defaulted = client.defaultQueryOptions({
        queryKey: ['a'],
        queryFn: () => of(1),
        staleTime: 0,
        gcTime: 1000,
        refetchOnWindowFocus: 'always',
        refetchOnMount: 'always',
        retryOnMount: true,
        refetchIntervalInBackground: false,
      })

      expect(defaulted.staleTime).toBe(0)
      expect(defaulted.gcTime).toBe(1000)
      expect(defaulted.retry).toBe(5)
      expect(defaulted.refetchOnWindowFocus).toBe('always')
      expect(defaulted.refetchOnReconnect).toBe(false)
      expect(defaulted.refetchOnMount).toBe('always')
      expect(defaulted.retryOnMount).toBe(true)
      expect(defaulted.refetchIntervalInBackground).toBe(false)
    })

    it("lets a query's own retry and retryDelay override the configured ones", () => {
      const retryDelay = () => 10
      const defaulted = client.defaultQueryOptions({
        queryKey: ['a'],
        queryFn: () => of(1),
        retry: 0,
        retryDelay,
      })

      expect(defaulted.retry).toBe(0)
      expect(defaulted.retryDelay).toBe(retryDelay)
    })

    it('applies the configured staleTime in fetchQuery', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      client.fetchQuery(['n'], queryFn)
      client.fetchQuery(['n'], queryFn)

      // staleTime 1234 keeps the data fresh, so no second fetch.
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('applies the configured retry and retryDelay in fetchQuery', fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.fetchQuery(['n'], () => {
        sent.push(Date.now() - start)

        return throwError(() => new Error('down'))
      })
      tick(1_000)

      // The first try, then 5 retries 100 ms apart.
      expect(sent).toEqual([0, 100, 200, 300, 400, 500])
    }))

    it('applies the configured staleTime in query()', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      client.query({ queryKey: ['n'], queryFn })
      client.query({ queryKey: ['n'], queryFn })

      // staleTime 1234 keeps the data fresh, so no second fetch.
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('applies the configured retry and retryDelay in query()', fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.query({
        queryKey: ['n'],
        queryFn: () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
      })
      tick(1_000)

      // The first try, then 5 retries 100 ms apart.
      expect(sent).toEqual([0, 100, 200, 300, 400, 500])
    }))

    it('lets the retry of a query() or fetchQuery() call override the configured one, 0 included', fakeAsync(() => {
      const start = Date.now()
      const fetched: number[] = []
      const queried: number[] = []

      client.fetchQuery(
        ['a'],
        () => {
          fetched.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
        { retry: 0 },
      )
      client.query({
        queryKey: ['b'],
        queryFn: () => {
          queried.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
        retry: 1,
      })
      tick(1_000)

      // No retry for fetchQuery(), and one for query(), the configured
      // retryDelay later.
      expect(fetched).toEqual([0])
      expect(queried).toEqual([0, 100])
    }))
  })

  describe('setQueryData / getQueryData', () => {
    it('round-trips data through the cache', () => {
      expect(client.getQueryData(['user', 1])).toBeUndefined()

      client.setQueryData(['user', 1], { name: 'Ann' })

      expect(client.getQueryData(['user', 1])).toEqual({ name: 'Ann' })
    })

    it('updates with a function receiving the previous value', () => {
      client.setQueryData<number[]>(['list'], [1, 2])
      client.setQueryData<number[]>(['list'], (prev) => [...(prev ?? []), 3])

      expect(client.getQueryData(['list'])).toEqual([1, 2, 3])
    })

    it('passes undefined to the updater when no data exists yet', () => {
      client.setQueryData<number[]>(['list'], (prev) => [...(prev ?? []), 1])

      expect(client.getQueryData(['list'])).toEqual([1])
    })

    it('is a no-op when the updater returns undefined', () => {
      client.setQueryData<number>(['n'], 5)
      client.setQueryData<number>(['n'], () => undefined)

      expect(client.getQueryData(['n'])).toBe(5)
    })

    it("doesn't create an entry when the updater returns undefined", () => {
      client.setQueryData<string[]>(['todos'], (todos) =>
        todos?.map((todo) => todo.toUpperCase()),
      )

      expect(client.getQueryCache().get(['todos'])).toBeUndefined()
    })

    it("doesn't create an entry for an undefined value", () => {
      // A rollback to what the key held before: nothing.
      const previous = client.getQueryData<string[]>(['todos'])

      client.setQueryData<string[]>(['todos'], previous)

      expect(client.getQueryCache().get(['todos'])).toBeUndefined()
    })

    it('writes into a new entry when the updater removes the key', () => {
      client.setQueryData(['todo'], 'v1')
      client.setQueryData<string>(['todo'], (todo) => {
        client.removeQueries({ queryKey: ['todo'] })

        return `${todo}!`
      })

      // Into the cache as the updater left it, not into the query it removed.
      expect(client.getQueryData(['todo'])).toBe('v1!')
    })

    // JSON data can have a field named `constructor`, e.g. a filter of cars
    // by the team that builds them, null while none is picked.
    it('accepts a key whose object has a null constructor field', () => {
      client.setQueryData(['cars', { constructor: null, year: 2024 }], 1)

      expect(
        client.getQueryData(['cars', { constructor: null, year: 2024 }]),
      ).toBe(1)
    })

    it('ignores property order in an object with a constructor field', () => {
      client.setQueryData(['cars', { constructor: 'ferrari', year: 2024 }], 1)

      expect(
        client.getQueryData(['cars', { year: 2024, constructor: 'ferrari' }]),
      ).toBe(1)
    })
  })

  describe('getQueryState', () => {
    it('returns undefined for a key the cache holds no query for', () => {
      expect(client.getQueryState(['todos'])).toBeUndefined()
    })

    it('reads the state of the query under that very key, not under a longer one', () => {
      client.setQueryData(['todos', 1], 'a')

      expect(client.getQueryState(['todos'])).toBeUndefined()
      expect(client.getQueryState(['todos', 1])).toEqual(
        jasmine.objectContaining({ status: 'success', data: 'a', error: null }),
      )
    })

    it('reads the state as it is at each call: a fetch in flight, a failed attempt, the final error and the mark it leaves', fakeAsync(() => {
      const attempts: Array<Subject<string>> = []
      const first = new Error('first')
      const last = new Error('last')

      client
        .query({
          queryKey: ['todos'],
          queryFn: () => {
            const attempt = new Subject<string>()

            attempts.push(attempt)

            return attempt
          },
          retry: 1,
          retryDelay: 10,
        })
        .catch(() => {})

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          fetchStatus: 'fetching',
        }),
      )

      attempts[0].error(first)

      // The retry waits 10 ms: still fetching, with the failure counted.
      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          fetchStatus: 'fetching',
          fetchFailureCount: 1,
          fetchFailureReason: first,
        }),
      )

      tick(10)
      attempts[1].error(last)

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          status: 'error',
          error: last,
          fetchStatus: 'idle',
          fetchFailureCount: 2,
          isInvalidated: true,
        }),
      )
    }))

    it('reads when data last landed and how many times it has, and whether a fetch is in flight', fakeAsync(() => {
      const response = new Subject<string>()

      client
        .query({ queryKey: ['todos'], queryFn: () => response })
        .catch(() => {})

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          dataUpdatedAt: 0,
          dataUpdateCount: 0,
          fetchStatus: 'fetching',
        }),
      )

      tick(1000)

      const landedAt = Date.now()

      response.next('a')
      response.complete()

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          dataUpdatedAt: landedAt,
          dataUpdateCount: 1,
          fetchStatus: 'idle',
        }),
      )

      tick(1000)
      client.setQueryData(['todos'], 'b')

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          dataUpdatedAt: landedAt + 1000,
          dataUpdateCount: 2,
        }),
      )
    }))

    it("marks a query whose fetch failed as invalidated, until it's back in 'success'", () => {
      const responses: Array<Subject<string>> = []
      const todos = {
        queryKey: ['todos'],
        queryFn: () => {
          const response = new Subject<string>()

          responses.push(response)

          return response
        },
      }
      const state = () => client.getQueryState<string>(['todos'])

      client.query(todos).catch(() => {})

      // A first load that hasn't failed isn't marked.
      expect(state()?.status).toBe('pending')
      expect(state()?.isInvalidated).toBe(false)

      responses[0].error(new Error('down'))

      expect(state()?.isInvalidated).toBe(true)

      // Tried again with no data, it reads like a first load, still marked.
      client.query(todos).catch(() => {})

      expect(state()?.status).toBe('pending')
      expect(state()?.isInvalidated).toBe(true)

      responses[1].next('a')
      responses[1].complete()

      expect(state()?.isInvalidated).toBe(false)

      // A refetch that fails over data marks it as well, and a cancelled
      // refetch leaves the mark as the failure left it.
      client.query(todos).catch(() => {})
      responses[2].error(new Error('down again'))

      expect(state()?.status).toBe('error')
      expect(state()?.isInvalidated).toBe(true)

      client.query(todos).catch(() => {})
      client.cancelQueries({ queryKey: ['todos'] })

      expect(state()?.status).toBe('error')
      expect(state()?.isInvalidated).toBe(true)

      client.setQueryData(['todos'], 'b')

      expect(state()?.isInvalidated).toBe(false)
    })

    it('gives the same object until the state changes, and leaves the one read before as it was', () => {
      client.setQueryData(['todos'], 'a')

      const before = client.getQueryState(['todos'])

      expect(client.getQueryState(['todos'])).toBe(before)

      void client.invalidateQueries({ queryKey: ['todos'] })

      // A new object, which holds the mark.
      expect(client.getQueryState(['todos'])).not.toBe(before)
      expect(client.getQueryState(['todos'])?.isInvalidated).toBe(true)
      expect(before?.isInvalidated).toBe(false)
    })

    it("holds TanStack Query's fields and nothing else", () => {
      client.setQueryData(['todos'], 'a')

      expect(Object.keys(client.getQueryState(['todos']) ?? {}).sort()).toEqual(
        [
          'data',
          'dataUpdateCount',
          'dataUpdatedAt',
          'error',
          'errorUpdateCount',
          'errorUpdatedAt',
          'fetchFailureCount',
          'fetchFailureReason',
          'fetchMeta',
          'fetchStatus',
          'isInvalidated',
          'status',
        ],
      )
    })
  })

  describe('getQueriesData', () => {
    it('reads each query the filters match, with undefined for one that holds no data yet', () => {
      client.setQueryData(['todos', 'list'], ['a', 'b'])
      client.setQueryData(['todos', 'list', 'done'], ['a'])
      client.setQueryData(['todos', 'detail', 'a'], 'a')
      // The open todos are loading for the first time.
      client
        .query({
          queryKey: ['todos', 'list', 'open'],
          queryFn: () => new Subject<string[]>(),
        })
        .catch(() => {})

      expect(client.getQueriesData({ queryKey: ['todos', 'list'] })).toEqual(
        jasmine.arrayWithExactContents([
          [
            ['todos', 'list'],
            ['a', 'b'],
          ],
          [['todos', 'list', 'done'], ['a']],
          [['todos', 'list', 'open'], undefined],
        ]),
      )
      expect(
        client.getQueriesData({ queryKey: ['todos', 'list'], exact: true }),
      ).toEqual([
        [
          ['todos', 'list'],
          ['a', 'b'],
        ],
      ])
      expect(client.getQueriesData({ queryKey: ['users'] })).toEqual([])
      expect(client.getQueriesData({}).length).toBe(4)
    })
  })

  describe('setQueriesData', () => {
    it('writes each query the filters match, and creates none', () => {
      client.setQueryData(['todos', 'list'], ['a', 'b'])
      client.setQueryData(['todos', 'list', 'done'], ['a', 'c'])
      client.setQueryData(['todos', 'detail', 'a'], 'a')

      const withoutA = (todos?: string[]) =>
        todos?.filter((todo) => todo !== 'a')

      client.setQueriesData(
        { queryKey: ['todos', 'list'], exact: true },
        withoutA,
      )

      expect(client.getQueryData(['todos', 'list'])).toEqual(['b'])
      expect(client.getQueryData(['todos', 'list', 'done'])).toEqual(['a', 'c'])

      client.setQueriesData({ queryKey: ['todos', 'list'] }, withoutA)
      // Nothing matches: no entry under the filters' key either.
      client.setQueriesData({ queryKey: ['users'] }, ['Ann'])

      expect(client.getQueryData(['todos', 'list', 'done'])).toEqual(['c'])
      expect(client.getQueryData(['todos', 'detail', 'a'])).toBe('a')
      expect(client.getQueryState(['users'])).toBeUndefined()
    })

    it('runs the updater on each match with its data and writes nothing where it gives undefined, but a value goes into every match', () => {
      client.setQueryData(['todos', 'list', 'done'], ['a'])
      client
        .query({
          queryKey: ['todos', 'list', 'open'],
          queryFn: () => new Subject<string[]>(),
        })
        .catch(() => {})

      const updater = jasmine
        .createSpy<(todos?: string[]) => string[] | undefined>('updater')
        .and.callFake((todos) => todos && [...todos, 'b'])

      client.setQueriesData({ queryKey: ['todos', 'list'] }, updater)

      expect(updater.calls.allArgs()).toEqual(
        jasmine.arrayWithExactContents([[['a']], [undefined]]),
      )
      expect(client.getQueryData(['todos', 'list', 'done'])).toEqual(['a', 'b'])
      // The open todos are left to their first load.
      expect(client.getQueryState(['todos', 'list', 'open'])).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          fetchStatus: 'fetching',
        }),
      )

      client.setQueriesData({ queryKey: ['todos', 'list'] }, ['z'])

      expect(client.getQueryData(['todos', 'list', 'open'])).toEqual(['z'])
    })

    it('merges each write as its query asks, the way setQueryData does', () => {
      const done = ['a']
      const open = ['b']

      client.setQueryData(['todos', 'list', 'done'], done)
      client.setQueryData(['todos', 'list', 'open'], open)

      // A component shows the open todos and asks for no structural sharing.
      @Component({ template: '' })
      class OpenTodos {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos', 'list', 'open'],
          queryFn: () => of(open),
          structuralSharing: false,
          staleTime: Infinity,
        }))
      }

      TestBed.createComponent(OpenTodos).detectChanges()
      client.setQueriesData<string[]>(
        { queryKey: ['todos', 'list'] },
        (todos) => todos && [...todos],
      )

      // An equal copy keeps the reference that the list held, unless its
      // query asks otherwise.
      expect(client.getQueryData(['todos', 'list', 'done'])).toBe(done)
      expect(client.getQueryData(['todos', 'list', 'open'])).not.toBe(open)
      expect(client.getQueryData(['todos', 'list', 'open'])).toEqual(open)
    })

    it('gives a pair for each match: the data the cache holds after the write, undefined where it wrote nothing', () => {
      const done = ['a']

      client.setQueryData(['todos', 'list', 'done'], done)
      // A list that the updater leaves as it is.
      client.setQueryData(['todos', 'list', 'all'], ['b'])
      client
        .query({
          queryKey: ['todos', 'list', 'open'],
          queryFn: () => new Subject<string[]>(),
        })
        .catch(() => {})

      const pairs = client.setQueriesData<string[]>(
        { queryKey: ['todos', 'list'] },
        (todos) => (todos?.includes('a') ? [...todos] : undefined),
      )

      expect(pairs).toEqual(
        jasmine.arrayWithExactContents([
          [['todos', 'list', 'done'], ['a']],
          [['todos', 'list', 'all'], undefined],
          [['todos', 'list', 'open'], undefined],
        ]),
      )
      // The equal copy merged into what the list held.
      expect(pairs.find(([key]) => key[2] === 'done')?.[1]).toBe(done)
    })

    it('counts each write as a fetch that landed and clears a stale mark, even with the data the query holds', () => {
      const { created: todos } = mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos', 'list', 'done'],
          queryFn: () => new Subject<string[]>(),
          initialData: ['a'],
          staleTime: Infinity,
        })),
      )

      void client.invalidateQueries({
        queryKey: ['todos'],
        refetchType: 'none',
      })

      expect(todos.isFetched()).toBe(false)
      expect(
        client.getQueryState(['todos', 'list', 'done'])?.isInvalidated,
      ).toBe(true)

      client.setQueriesData<string[]>(
        { queryKey: ['todos', 'list'] },
        (list) => list,
      )

      expect(todos.isFetched()).toBe(true)
      expect(
        client.getQueryState(['todos', 'list', 'done'])?.isInvalidated,
      ).toBe(false)
    })

    it('updates a component that shows a match', () => {
      @Component({ template: '' })
      class DoneTodos {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos', 'list', 'done'],
          queryFn: () => of(['a']),
        }))
      }

      const fixture = TestBed.createComponent(DoneTodos)

      fixture.detectChanges()
      client.setQueriesData<string[]>(
        { queryKey: ['todos', 'list'] },
        (todos) => todos && [...todos, 'b'],
      )

      expect(fixture.componentInstance.todos.data()).toEqual(['a', 'b'])
    })
  })

  // query() takes a query's options as they are, such as a queryOptions()
  // definition: what fetching the query needs comes from them, and what only
  // a component does with a query doesn't apply.
  describe('query', () => {
    it("doesn't refetch data that's fresh for the options' staleTime", fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const todos = { queryKey: ['todos'], queryFn, staleTime: 60_000 }

      client.query(todos)
      tick(59_999)

      const result = settled(client.query(todos))

      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.value).toBe(1)
    }))

    it("removes a query nobody shows the options' gcTime after its fetch lands", fakeAsync(() => {
      client.query({
        queryKey: ['todos'],
        queryFn: () => of('v1'),
        gcTime: 1000,
      })

      tick(999)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('restarts a pending gc countdown when query() asks for longer on a cache hit', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
      const todos = { queryKey: ['todos'], queryFn, staleTime: Infinity }

      client.query({ ...todos, gcTime: 1000 })
      tick(500)
      client.query({ ...todos, gcTime: 2000 })
      tick(500)
      expect(client.getQueryData(['todos'])).toBe('v1')

      client.query({ ...todos, gcTime: 2000 })
      client.query({ ...todos, gcTime: 1000 })
      tick(1499)
      expect(client.getQueryData(['todos'])).toBe('v1')
      expect(queryFn).toHaveBeenCalledTimes(1)
      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('keeps fresh data for a longer gcTime requested after the last component leaves', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
      const todos = { queryKey: ['todos'], queryFn, staleTime: Infinity }

      @Component({ template: '' })
      class Todos {
        readonly todos = injectQuery(() => ({ ...todos, gcTime: 1000 }))
      }

      const fixture = TestBed.createComponent(Todos)

      fixture.detectChanges()
      flushMicrotasks()
      fixture.destroy()

      client.query(todos)
      tick(1500)
      expect(client.getQueryData(['todos'])).toBe('v1')
      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    it('retries a failing fetch as the options say', fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.query({
        queryKey: ['n'],
        queryFn: () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
        retry: 2,
        retryDelay: 10,
      })
      tick(60_000)

      expect(sent).toEqual([0, 10, 20])
    }))

    it("doesn't retry a failing fetch unless asked", fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.query({
        queryKey: ['n'],
        queryFn: () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
      })
      tick(60_000)

      expect(sent).toEqual([0])
    }))

    it("doesn't retry with retry: undefined written out, as with none", fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.query({
        queryKey: ['n'],
        queryFn: () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
        retry: undefined,
      })
      tick(60_000)

      expect(sent).toEqual([0])
    }))

    it("waits out the retries of a fetch it joins, such as a component's", fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []
      const failing = (): Observable<string> => {
        sent.push(Date.now() - start)

        return throwError(() => new Error('down'))
      }
      const { fixture } = mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: failing,
          retry: 2,
          retryDelay: 100,
        })),
      )
      const result = settled(
        client.query({ queryKey: ['todos'], queryFn: failing }),
      )

      tick(199)
      expect(result).toEqual({})

      tick(1)
      expect(result.error).toEqual(new Error('down'))
      expect(sent).toEqual([0, 100, 200])

      fixture.destroy()
    }))

    // A call that fails before any fetch settles its promise all the same,
    // so a caller that handles the promise hears of it there.
    it('rejects, rather than throwing, when an initialData function throws', fakeAsync(() => {
      const error = new Error('boom')
      let result: { value?: string; error?: unknown } = {}

      expect(() => {
        result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of('v1'),
            initialData: (): string => {
              throw error
            },
          }),
        )
      }).not.toThrow()
      flushMicrotasks()

      expect(result.error).toBe(error)
    }))

    it("rejects, rather than throwing, when the key can't be hashed", fakeAsync(() => {
      let result: { value?: string; error?: unknown } = {}

      expect(() => {
        result = settled(
          client.query({ queryKey: ['todo', 1n], queryFn: () => of('v1') }),
        )
      }).not.toThrow()
      flushMicrotasks()

      expect(result.error).toBeInstanceOf(TypeError)
    }))

    it('rejects, rather than throwing, when a staleTime function throws', fakeAsync(() => {
      client.setQueryData(['todos'], 'cached')

      const error = new Error('boom')
      let result: { value?: string; error?: unknown } = {}

      expect(() => {
        result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of('v1'),
            staleTime: (): number => {
              throw error
            },
          }),
        )
      }).not.toThrow()
      flushMicrotasks()

      expect(result.error).toBe(error)
    }))

    it("resolves with the data the cache holds for staleTime 'static', even once it's invalidated or a refetch of it failed, and fetches a key that holds none", fakeAsync(() => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))

      client.setQueryData(['todos'], 'cached')
      void client.invalidateQueries({ queryKey: ['todos'] })
      client.setQueryData(['failed'], 'cached')
      client
        .query({
          queryKey: ['failed'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => undefined)

      const todos = settled(
        client.query({ queryKey: ['todos'], queryFn, staleTime: 'static' }),
      )
      const failed = settled(
        client.query({ queryKey: ['failed'], queryFn, staleTime: 'static' }),
      )
      const created = settled(
        client.query({ queryKey: ['new'], queryFn, staleTime: 'static' }),
      )

      flushMicrotasks()

      expect(todos.value).toBe('cached')
      expect(failed.value).toBe('cached')
      expect(created.value).toBe('fetched')
      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    it('asks a staleTime function with the query, and goes by its answer', fakeAsync(() => {
      client.setQueryData(['todos'], 'cached')

      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const staleTime = jasmine
        .createSpy('staleTime')
        .and.returnValues('static', 0)
      const kept = settled(
        client.query({ queryKey: ['todos'], queryFn, staleTime }),
      )

      expect(staleTime).toHaveBeenCalledOnceWith({
        queryKey: ['todos'],
        queryHash: '["todos"]',
        state: client.getQueryState(['todos']),
        meta: undefined,
      })

      const fetched = settled(
        client.query({ queryKey: ['todos'], queryFn, staleTime }),
      )

      flushMicrotasks()

      expect(kept.value).toBe('cached')
      expect(fetched.value).toBe('fetched')
    }))

    it("stores the response as is with the options' structuralSharing: false", () => {
      client.setQueryData(['n'], { id: 1, tags: ['a'] })

      const cached = client.getQueryData(['n'])

      client.query({
        queryKey: ['n'],
        queryFn: () => of({ id: 1, tags: ['a'] }),
        structuralSharing: false,
      })

      expect(client.getQueryData(['n'])).not.toBe(cached)
      expect(client.getQueryData(['n'])).toEqual({ id: 1, tags: ['a'] })
    })

    it('waits for a fetch of the key in flight rather than fetching again', fakeAsync(() => {
      const response = new Subject<string>()
      const second = jasmine.createSpy('second')

      client.query({ queryKey: ['todos'], queryFn: () => response })

      const result = settled(
        client.query({ queryKey: ['todos'], queryFn: second }),
      )

      response.next('v1')
      response.complete()
      flushMicrotasks()

      expect(result.value).toBe('v1')
      expect(second).not.toHaveBeenCalled()
    }))

    it("fetches whatever the options' enabled says", () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))

      client.query({ queryKey: ['todos'], queryFn, enabled: false })

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['todos'])).toBe('v1')
    })

    it("doesn't poll with the options' refetchInterval", fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))

      client.query({ queryKey: ['todos'], queryFn, refetchInterval: 10 })
      tick(1000)

      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    it("doesn't refetch on focus or reconnect, whatever the options say", fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))

      client.query({
        queryKey: ['todos'],
        queryFn,
        refetchOnWindowFocus: 'always',
        refetchOnReconnect: 'always',
      })
      leaveAndComeBack()
      goOfflineAndBack()

      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    it("leaves the options' placeholderData out of the cache", () => {
      client.query({
        queryKey: ['todos'],
        queryFn: () => new Subject<string>(),
        placeholderData: 'placeholder',
      })

      expect(client.getQueryData(['todos'])).toBeUndefined()
    })

    describe('with a select', () => {
      it('resolves with what it makes of the data, which the cache keeps as it is', fakeAsync(() => {
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of(['a', 'b']),
            select: (todos) => todos.length,
          }),
        )

        flushMicrotasks()

        expect(result.value).toBe(2)
        expect(client.getQueryData(['todos'])).toEqual(['a', 'b'])
      }))

      it('resolves with what it makes of data that is still fresh, without a request', fakeAsync(() => {
        const queryFn = jasmine
          .createSpy<() => Observable<string[]>>('queryFn')
          .and.returnValue(of([]))

        client.setQueryData(['todos'], ['a', 'b'])

        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn,
            staleTime: Infinity,
            select: (todos) => todos.length,
          }),
        )

        flushMicrotasks()

        expect(result.value).toBe(2)
        expect(queryFn).not.toHaveBeenCalled()
      }))

      it('gives each call that shares a request what its own select makes of the data', fakeAsync(() => {
        const response = new Subject<string[]>()
        const queryFn = jasmine
          .createSpy<() => Observable<string[]>>('queryFn')
          .and.returnValue(response)
        const todos = { queryKey: ['todos'], queryFn }
        const list = settled(client.query(todos))
        const total = settled(
          client.query({ ...todos, select: (titles) => titles.length }),
        )
        const first = settled(
          client.query({ ...todos, select: (titles) => titles[0] }),
        )

        response.next(['a', 'b'])
        response.complete()
        flushMicrotasks()

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(list.value).toEqual(['a', 'b'])
        expect(total.value).toBe(2)
        expect(first.value).toBe('a')
      }))

      it('rejects with what it throws, and the query has its data', fakeAsync(() => {
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of(['a', 'b']),
            select: () => {
              throw new Error('no todo')
            },
          }),
        )

        flushMicrotasks()

        expect(result.error).toEqual(new Error('no todo'))
        expect(client.getQueryState(['todos'])).toEqual(
          jasmine.objectContaining({ status: 'success', data: ['a', 'b'] }),
        )
      }))

      it('rejects, rather than throwing, when it throws on data that is still fresh', fakeAsync(() => {
        client.setQueryData(['todos'], ['a', 'b'])

        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of(['c']),
            staleTime: Infinity,
            select: () => {
              throw new Error('no todo')
            },
          }),
        )

        flushMicrotasks()

        expect(result.error).toEqual(new Error('no todo'))
      }))

      it('surfaces what it throws as an unhandled rejection when nobody waits for it, since it shows nowhere else', fakeAsync(() => {
        client.query({
          queryKey: ['todos'],
          queryFn: () => of(['a', 'b']),
          select: () => {
            throw new Error('no todo')
          },
        })

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).toThrowError(/no todo/)
      }))

      it("rejects with the error of a failed fetch, and doesn't run it", fakeAsync(() => {
        const select = jasmine.createSpy<(todos: string[]) => number>('select')
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => throwError(() => new Error('down')),
            select,
          }),
        )

        flushMicrotasks()

        expect(result.error).toEqual(new Error('down'))
        expect(select).not.toHaveBeenCalled()
      }))

      it("doesn't surface a failed fetch nobody waits for as an unhandled rejection", fakeAsync(() => {
        client.query({
          queryKey: ['todos'],
          queryFn: () => throwError(() => new Error('down')),
          select: (todos: string[]) => todos.length,
        })

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).not.toThrow()
        expect(client.getQueryState(['todos'])?.status).toBe('error')
      }))
    })

    // As for a component showing the key: initialData seeds a key with no
    // data, and staleTime decides whether the seed is fetched over.
    describe('with initialData', () => {
      it('resolves with it, without a request, while it is fresh', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn,
            initialData: 'seed',
            staleTime: 60_000,
          }),
        )

        flushMicrotasks()

        expect(result.value).toBe('seed')
        expect(queryFn).not.toHaveBeenCalled()
        expect(client.getQueryData(['todos'])).toBe('seed')
      }))

      it('seeds the key, then fetches over the seed once it is stale', fakeAsync(() => {
        const response = new Subject<string>()
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => response,
            initialData: 'seed',
          }),
        )

        expect(client.getQueryData(['todos'])).toBe('seed')

        response.next('v1')
        response.complete()
        flushMicrotasks()

        expect(result.value).toBe('v1')
        expect(client.getQueryData(['todos'])).toBe('v1')
      }))

      it('takes initialDataUpdatedAt as when the seed was fetched', () => {
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.returnValue(new Subject<string>())

        client.query({
          queryKey: ['todos'],
          queryFn,
          initialData: 'seed',
          initialDataUpdatedAt: Date.now() - 60_000,
          staleTime: 60_000,
        })

        // Fetched a minute ago, the seed is stale for a staleTime of a minute.
        expect(client.getQueryData(['todos'])).toBe('seed')
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("seeds nothing when it's a function that gives undefined", fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn,
            initialData: () => undefined,
            staleTime: 60_000,
          }),
        )

        flushMicrotasks()

        expect(result.value).toBe('v1')
        expect(queryFn).toHaveBeenCalledTimes(1)
      }))

      it("doesn't seed a key that holds data", () => {
        client.setQueryData(['todos'], 'cached')
        client.query({
          queryKey: ['todos'],
          queryFn: () => new Subject<string>(),
          initialData: 'seed',
        })

        expect(client.getQueryData(['todos'])).toBe('cached')
      })

      it("resolves with a fresh seed at once, while the key's first load is in flight", fakeAsync(() => {
        const load = new Subject<string>()
        const { fixture } = mountHost(() =>
          injectQuery(() => ({ queryKey: ['todos'], queryFn: () => load })),
        )
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn: () => of('not asked'),
            initialData: 'seed',
            staleTime: 60_000,
          }),
        )

        flushMicrotasks()
        expect(result.value).toBe('seed')

        load.next('first')
        load.complete()
        expect(client.getQueryData(['todos'])).toBe('first')

        fixture.destroy()
      }))

      it('seeds a key whose fetch failed before it had any data', fakeAsync(() => {
        client.query({
          queryKey: ['todos'],
          queryFn: () => throwError(() => new Error('down')),
        })
        flushMicrotasks()

        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
        const result = settled(
          client.query({
            queryKey: ['todos'],
            queryFn,
            initialData: 'seed',
            staleTime: 60_000,
          }),
        )

        flushMicrotasks()

        expect(result.value).toBe('seed')
        expect(queryFn).not.toHaveBeenCalled()
      }))

      it("keeps a key it seeds for the options' gcTime, when that's longer than the key's", fakeAsync(() => {
        // A first load that fails leaves the key with no data, kept for 1 s.
        client.query({
          queryKey: ['todos'],
          queryFn: () => throwError(() => new Error('down')),
          gcTime: 1000,
        })
        flushMicrotasks()

        client.query({
          queryKey: ['todos'],
          queryFn: () => of('v1'),
          initialData: 'seed',
          staleTime: 60_000,
          gcTime: 10_000,
        })

        tick(9_999)
        expect(client.getQueryData(['todos'])).toBe('seed')

        tick(1)
        expect(client.getQueryData(['todos'])).toBeUndefined()
      }))
    })
  })

  // A list of the items 0 to 7, two to a page: the pages are asked for with
  // the params 0, 2, 4 and 6 (see server()).
  describe('infiniteQuery', () => {
    it('fetches the first page with initialPageParam, and resolves with the list', fakeAsync(() => {
      const api = server()
      const result = settled(client.infiniteQuery(listOptions(api)))

      flushMicrotasks()

      expect(api.sent).toEqual([0])
      expect(result.value).toEqual({ pages: [api.page(0)], pageParams: [0] })
      expect(client.getQueryData(['list'])).toBe(result.value)
    }))

    it('fetches as many pages as `pages` asks for, each with the param getNextPageParam gives for the page before', fakeAsync(() => {
      const api = server()
      const result = settled(
        client.infiniteQuery({ ...listOptions(api), pages: 3 }),
      )

      flushMicrotasks()

      expect(api.sent).toEqual([0, 2, 4])
      expect(result.value).toEqual(threePages(api))
    }))

    it('fetches fewer pages than `pages` asks for once getNextPageParam gives no next one', fakeAsync(() => {
      const api = server()

      client.infiniteQuery({ ...listOptions(api), pages: 5 })

      expect(api.sent).toEqual([0, 2, 4, 6])
    }))

    it("refetches every page a stale list holds, in order, from the first page's own param", fakeAsync(() => {
      const api = server()

      client.setQueryData<List>(['list'], {
        pages: [api.page(2), api.page(4), api.page(6)],
        pageParams: [2, 4, 6],
      })
      // Item 3 is deleted: each page after the first is asked for with the
      // param getNextPageParam gives for the page just fetched.
      api.items = [0, 1, 2, 4, 5, 6, 7]

      const result = settled(client.infiniteQuery(listOptions(api)))

      flushMicrotasks()

      expect(api.sent).toEqual([2, 5, 7])
      expect(result.value).toEqual({
        pages: [api.page(2), api.page(5), api.page(7)],
        pageParams: [2, 5, 7],
      })
    }))

    it('fetches only the first `pages` pages of a stale list that holds more', fakeAsync(() => {
      const api = server()

      client.setQueryData<List>(['list'], threePages(api))

      const result = settled(
        client.infiniteQuery({ ...listOptions(api), pages: 1 }),
      )

      flushMicrotasks()

      expect(api.sent).toEqual([0])
      expect(result.value).toEqual({ pages: [api.page(0)], pageParams: [0] })
    }))

    it('fetches only the first page with `pages: 0`, however many pages a stale list holds', fakeAsync(() => {
      const api = server()

      client.setQueryData<List>(['list'], threePages(api))

      const result = settled(
        client.infiniteQuery({ ...listOptions(api), pages: 0 }),
      )

      flushMicrotasks()

      expect(api.sent).toEqual([0])
      expect(result.value).toEqual({ pages: [api.page(0)], pageParams: [0] })
    }))

    it('fetches as many pages as `pages` asks for of a stale list that holds fewer', fakeAsync(() => {
      const api = server()

      client.setQueryData<List>(['list'], {
        pages: [api.page(0)],
        pageParams: [0],
      })

      const result = settled(
        client.infiniteQuery({ ...listOptions(api), pages: 3 }),
      )

      flushMicrotasks()

      expect(api.sent).toEqual([0, 2, 4])
      expect(result.value).toEqual(threePages(api))
    }))

    it("leaves a list that's fresh for the options' staleTime as it is, whatever `pages` asks for", fakeAsync(() => {
      const api = server()
      const options = listOptions(api, { staleTime: 60_000 })

      client.infiniteQuery(options)
      tick(59_999)

      const result = settled(client.infiniteQuery({ ...options, pages: 3 }))

      flushMicrotasks()

      expect(api.sent).toEqual([0])
      expect(result.value).toEqual({ pages: [api.page(0)], pageParams: [0] })
    }))

    it("removes a list nobody shows the options' gcTime after its fetch lands", fakeAsync(() => {
      const api = server()

      client.infiniteQuery(listOptions(api, { gcTime: 1000 }))

      tick(999)
      expect(client.getQueryData(['list'])).toBeDefined()

      tick(1)
      expect(client.getQueryData(['list'])).toBeUndefined()
    }))

    it('counts the pages it fetches, not the pages maxPages keeps', fakeAsync(() => {
      const api = server()
      const result = settled(
        client.infiniteQuery({
          ...listOptions(api, { maxPages: 2 }),
          pages: 3,
        }),
      )

      flushMicrotasks()

      expect(api.sent).toEqual([0, 2, 4])
      expect(result.value).toEqual({
        pages: [api.page(2), api.page(4)],
        pageParams: [2, 4],
      })
    }))

    it("doesn't retry a page that fails unless asked, and the list keeps the pages it held", fakeAsync(() => {
      const api = server()

      client.setQueryData<List>(['list'], threePages(api))
      api.failOnce.add(2)

      const result = settled(client.infiniteQuery(listOptions(api)))

      tick(60_000)

      expect(api.sent).toEqual([0, 2])
      expect(result.error).toEqual(new Error('page 2 failed'))
      expect(client.getQueryData(['list'])).toEqual(threePages(api))
    }))

    it("lets a component that shows the key afterwards show the list without a fetch while it's fresh, and add the next page", fakeAsync(() => {
      const api = server()

      client.infiniteQuery(listOptions(api, { staleTime: 60_000 }))

      const { fixture, created: list } = mountHost(() =>
        injectInfiniteQuery(() => listOptions(api, { staleTime: 60_000 })),
      )

      expect(list.data()).toEqual({ pages: [api.page(0)], pageParams: [0] })
      expect(list.isFetching()).toBe(false)
      expect(list.hasNextPage()).toBe(true)

      list.fetchNextPage()
      flushMicrotasks()

      expect(api.sent).toEqual([0, 2])
      expect(list.data()).toEqual({
        pages: [api.page(0), api.page(2)],
        pageParams: [0, 2],
      })

      fixture.destroy()
    }))

    it('goes on with its own queryFn once a component that joined its fetch moves to another key', fakeAsync(() => {
      const sent: string[] = []
      const answers: Array<() => void> = []
      // Promise query functions that don't read the signal: the component
      // leaving the key doesn't stop the fetch.
      const pagesOf =
        (who: string) =>
        ({
          queryKey: [, list],
          pageParam,
        }: InfiniteQueryFunctionContext<QueryKey, number>): Promise<Page> => {
          sent.push(`${who} ${list}:${pageParam}`)

          return new Promise((resolve) =>
            answers.push(() =>
              resolve({
                items: [`${list}:${pageParam}`],
                next: pageParam < 4 ? pageParam + 2 : null,
                previous: null,
              }),
            ),
          )
        }
      const listOf = (list: number, who: string) => ({
        queryKey: ['list', list],
        queryFn: pagesOf(who),
        initialPageParam: 0,
        getNextPageParam: (lastPage: Page) => lastPage.next,
      })
      const result = settled(
        client.infiniteQuery({ ...listOf(1, 'call'), pages: 3 }),
      )
      // The list opens while the prefetch runs, so the component joins its
      // fetch, then moves to another list before the first page is in.
      const { fixture, value } = mountHost(
        (list) => injectInfiniteQuery(() => listOf(list(), 'component')),
        1,
      )

      value.set(2)
      fixture.detectChanges()

      for (let i = 0; i < 5; i++) {
        answers.splice(0).forEach((answer) => answer())
        flushMicrotasks()
      }

      expect(sent).toEqual([
        'call 1:0',
        'component 2:0',
        'call 1:2',
        'call 1:4',
      ])
      expect(result.value?.pageParams).toEqual([0, 2, 4])

      fixture.destroy()
    }))

    it('waits for a fetch of the list in flight, whatever `pages` asks for', fakeAsync(() => {
      const api = server()

      api.hold.add(0)

      const { fixture } = mountHost(() =>
        injectInfiniteQuery(() => listOptions(api)),
      )
      const result = settled(
        client.infiniteQuery({ ...listOptions(api), pages: 3 }),
      )

      api.answer(0)
      flushMicrotasks()

      expect(api.sent).toEqual([0])
      expect(result.value).toEqual({ pages: [api.page(0)], pageParams: [0] })

      fixture.destroy()
    }))

    it('resolves with what select makes of the pages, which the cache keeps', fakeAsync(() => {
      const api = server()
      const result = settled(
        client.infiniteQuery({
          ...listOptions(api, {
            select: ({ pages }) => pages.flatMap((page) => page.items),
          }),
          pages: 2,
        }),
      )

      flushMicrotasks()

      expect(result.value).toEqual([...api.page(0).items, ...api.page(2).items])
      expect(client.getQueryData(['list'])).toEqual({
        pages: [api.page(0), api.page(2)],
        pageParams: [0, 2],
      })
    }))

    // As for query(): initialData seeds a key with no data, and staleTime
    // decides whether the seed is fetched over.
    describe('with initialData', () => {
      it('resolves with a fresh seed, without a request', fakeAsync(() => {
        const api = server()
        const seed: List = { pages: [api.page(4)], pageParams: [4] }
        const result = settled(
          client.infiniteQuery(
            listOptions(api, { initialData: seed, staleTime: 60_000 }),
          ),
        )

        flushMicrotasks()

        expect(result.value).toBe(seed)
        expect(api.sent).toEqual([])
      }))

      it("refetches every page of a stale seed, from its first page's param", fakeAsync(() => {
        const api = server()
        const seed: List = {
          pages: [api.page(2), api.page(4)],
          pageParams: [2, 4],
        }

        // The server's list has changed since the seed was read.
        api.version = 1

        const result = settled(
          client.infiniteQuery(listOptions(api, { initialData: seed })),
        )

        flushMicrotasks()

        expect(api.sent).toEqual([2, 4])
        expect(result.value).toEqual({
          pages: [api.page(2), api.page(4)],
          pageParams: [2, 4],
        })
      }))
    })
  })

  describe('fetchQuery', () => {
    it('resolves with the data itself, also with the options of a definition that has a select', fakeAsync(() => {
      const count = queryOptions({
        queryKey: ['todos'],
        queryFn: () => of(['a', 'b']),
        select: (todos) => todos.length,
      })
      const result = settled(
        client.fetchQuery(count.queryKey, count.queryFn, count),
      )

      flushMicrotasks()

      expect(result.value).toEqual(['a', 'b'])
    }))

    it('populates the cache from the queryFn', () => {
      client.fetchQuery(['n'], () => of(10))
      expect(client.getQueryData(['n'])).toBe(10)
    })

    it('hands queryFn the key and a signal', () => {
      const contexts: QueryFunctionContext[] = []

      client.fetchQuery(['todo', 1], (context) => {
        contexts.push(context)

        return of('todo 1')
      })

      expect(contexts.length).toBe(1)
      expect(contexts[0].queryKey).toEqual(['todo', 1])
      expect(contexts[0].signal).toBeInstanceOf(AbortSignal)
      expect(contexts[0].signal.aborted).toBe(false)
    })

    it('does not refetch fresh data within staleTime', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      client.fetchQuery(['n'], queryFn, { staleTime: Infinity })
      client.fetchQuery(['n'], queryFn, { staleTime: Infinity })

      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it("resolves with the data the cache holds for staleTime 'static', even once it's invalidated", fakeAsync(() => {
      client.setQueryData(['n'], 1)
      void client.invalidateQueries({ queryKey: ['n'] })

      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(2))
      const result = settled(
        client.fetchQuery(['n'], queryFn, { staleTime: 'static' }),
      )

      flushMicrotasks()

      expect(result.value).toBe(1)
      expect(queryFn).not.toHaveBeenCalled()
    }))

    it('removes a query nobody shows the gcTime it asks for after the fetch lands', fakeAsync(() => {
      client.fetchQuery(['todos'], () => of('v1'), { gcTime: 1000 })

      tick(999)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('dedupes an in-flight fetch without cancelRefetch', () => {
      const first = jasmine
        .createSpy('first')
        .and.returnValue(new Promise<number>(() => {})) // never resolves
      const second = jasmine.createSpy('second')

      client.fetchQuery(['n'], first)
      client.fetchQuery(['n'], second, { staleTime: 0 })

      expect(second).not.toHaveBeenCalled()
    })

    it('cancelRefetch restarts an in-flight fetch of a key with data, with a fresh queryFn', fakeAsync(() => {
      const first = jasmine
        .createSpy('first')
        .and.returnValue(new Promise<number>(() => {})) // never resolves
      const second = jasmine
        .createSpy('second')
        .and.returnValue(Promise.resolve(2))

      client.setQueryData(['n'], 1)
      client.fetchQuery(['n'], first)
      client.fetchQuery(['n'], second, { staleTime: 0, cancelRefetch: true })
      tick()

      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['n'])).toBe(2)
    }))

    it("cancelRefetch doesn't let a request that fails as its signal is aborted fail the fetch it replaces", fakeAsync(() => {
      // The key holds data, stale at once, so fetchQuery() refetches it.
      client.setQueryData(['todos'], 'cached')

      const first = settled(
        client.fetchQuery(
          ['todos'],
          ({ signal }) =>
            new Observable<string>((subscriber) => {
              signal.addEventListener('abort', () =>
                subscriber.error(new Error('aborted')),
              )
            }),
        ),
      )
      const second = settled(
        client.fetchQuery(['todos'], () => of('fresh'), {
          cancelRefetch: true,
        }),
      )

      flushMicrotasks()

      // Whoever waited for the replaced fetch gets the one that replaced it.
      expect(first).toEqual({ value: 'fresh' })
      expect(second).toEqual({ value: 'fresh' })
    }))

    it('cancelRefetch lets a fetch of a key with no data land, then fetches once more with its own queryFn', fakeAsync(() => {
      const load = new Subject<number>()
      const again = new Subject<number>()
      const first = settled(client.fetchQuery(['n'], () => load))
      const second = settled(
        client.fetchQuery(['n'], () => again, { cancelRefetch: true }),
      )

      expect(load.observed).toBe(true)
      expect(again.observed).toBe(false)

      load.next(1)
      load.complete()
      flushMicrotasks()

      expect(first.value).toBe(1)
      expect(again.observed).toBe(true)
      expect(second).toEqual({})

      again.next(2)
      again.complete()
      flushMicrotasks()

      expect(second.value).toBe(2)
      expect(client.getQueryData(['n'])).toBe(2)
    }))

    it('cancelRefetch rejects with a CancelledError once the key is removed during the fetch it waits for', fakeAsync(() => {
      client.fetchQuery(['n'], () => new Subject<number>())

      const waiting = settled(
        client.fetchQuery(['n'], () => new Subject<number>(), {
          cancelRefetch: true,
        }),
      )

      client.removeQueries({ queryKey: ['n'] })
      flushMicrotasks()

      expect(waiting.error).toEqual(jasmine.any(CancelledError))
    }))

    it('cancelRefetch fetches once more with the queryFn of the call made last', fakeAsync(() => {
      const load = new Subject<number>()
      const earlier = jasmine.createSpy('earlier').and.returnValue(of(1))
      const later = jasmine.createSpy('later').and.returnValue(of(2))

      client.fetchQuery(['n'], () => load)
      client.fetchQuery(['n'], earlier, { cancelRefetch: true })
      client.fetchQuery(['n'], later, { cancelRefetch: true })

      load.next(0)
      load.complete()
      flushMicrotasks()

      expect(earlier).not.toHaveBeenCalled()
      expect(later).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['n'])).toBe(2)
    }))

    it('cancelRefetch fetches once more with its own queryFn and retry, not those of a component showing the key, even one that asked too', fakeAsync(() => {
      const load = new Subject<string>()
      const componentFn = jasmine.createSpy('componentFn').and.returnValue(load)

      @Component({ template: '' })
      class Todos {
        readonly todos = injectQuery(() => ({
          queryKey: ['n'],
          queryFn: componentFn,
          retry: 3,
          retryDelay: 10,
        }))
      }

      TestBed.createComponent(Todos).detectChanges()

      const error = new Error('down')
      const mine = jasmine
        .createSpy('mine')
        .and.returnValue(throwError(() => error))
      const result = settled(
        client.fetchQuery(['n'], mine, { cancelRefetch: true }),
      )

      // The component asks for a refetch after the call.
      client.invalidateQueries({ queryKey: ['n'] })
      load.next('first')
      load.complete()
      flushMicrotasks()

      // Not retried: fetchQuery doesn't retry unless asked.
      expect(mine).toHaveBeenCalledTimes(1)
      expect(componentFn).toHaveBeenCalledTimes(1)
      expect(result.error).toBe(error)
    }))

    it("cancelRefetch still fetches once more after a component's first load once the component is gone", fakeAsync(() => {
      const load = deferred<string>()

      @Component({ template: '' })
      class Todos {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => load.promise,
        }))
      }

      const fixture = TestBed.createComponent(Todos)

      fixture.detectChanges()

      const fresh = jasmine.createSpy('fresh').and.returnValue(of('fresh'))
      const result = settled(
        client.fetchQuery(['todos'], fresh, { cancelRefetch: true }),
      )

      // fetchQuery needs no component: the one showing the key goes away
      // while its first load runs on.
      fixture.destroy()
      load.resolve('old')
      flushMicrotasks()

      expect(fresh).toHaveBeenCalledTimes(1)
      expect(result.value).toBe('fresh')
    }))

    it('cancelRefetch rejects with a CancelledError when the last component leaves the Observable load it waits behind', fakeAsync(() => {
      @Component({ template: '' })
      class Todos {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => new Subject<string>(),
        }))
      }

      const fixture = TestBed.createComponent(Todos)

      fixture.detectChanges()

      const fresh = jasmine.createSpy('fresh').and.returnValue(of('fresh'))
      const result = settled(
        client.fetchQuery(['todos'], fresh, { cancelRefetch: true }),
      )

      // Leaving stops the load, as it would stop any Observable fetch.
      fixture.destroy()
      flushMicrotasks()

      expect(fresh).not.toHaveBeenCalled()
      expect(result.error).toEqual(jasmine.any(CancelledError))
    }))

    it('cancelRefetch hands its queryFn over to the retries of the fetch it waits for', fakeAsync(() => {
      const loadA = jasmine
        .createSpy('loadA')
        .and.returnValue(throwError(() => new Error('blip')))
      const loadB = jasmine.createSpy('loadB').and.returnValue(of('B'))

      client.fetchQuery(['n'], loadA, { retry: 1, retryDelay: 10 })

      const result = settled(
        client.fetchQuery(['n'], loadB, { cancelRefetch: true }),
      )

      tick(10)
      flushMicrotasks()

      // The retry went out after the call, with its queryFn.
      expect(loadA).toHaveBeenCalledTimes(1)
      expect(loadB).toHaveBeenCalledTimes(1)
      expect(result.value).toBe('B')
    }))

    it('cancelRefetch rejects with the error of a retry that went out after the call', fakeAsync(() => {
      const responses: Array<Subject<string>> = []

      @Component({ template: '' })
      class Todos {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => {
            const response = new Subject<string>()

            responses.push(response)

            return response
          },
          retry: 1,
          retryDelay: 10,
        }))
      }

      TestBed.createComponent(Todos).detectChanges()

      const callerFn = jasmine.createSpy('callerFn').and.returnValue(of('mine'))
      const result = settled(
        client.fetchQuery(['todos'], callerFn, { cancelRefetch: true }),
      )

      responses[0].error(new Error('first'))
      tick(10)

      // The retry went out after the call, so it reads the data after it:
      // its failure is the call's.
      const error = new Error('second')

      responses[1].error(error)
      flushMicrotasks()

      expect(callerFn).not.toHaveBeenCalled()
      expect(result.error).toBe(error)
    }))

    it('cancelRefetch resolves with the data written meanwhile when the fetch it waits behind is cancelled', fakeAsync(() => {
      client.fetchQuery(['todos'], () => new Subject<string>())

      const result = settled(
        client.fetchQuery(['todos'], () => of('fresh'), {
          cancelRefetch: true,
        }),
      )

      client.setQueryData(['todos'], 'written')
      client.cancelQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      expect(result.value).toBe('written')
    }))

    it("doesn't retry a failing fetch unless asked", fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.fetchQuery(['n'], () => {
        sent.push(Date.now() - start)

        return throwError(() => new Error('down'))
      })
      tick(60_000)

      // Whoever waits for the data hears of the failure at once.
      expect(sent).toEqual([0])
    }))

    it('retries a failing fetch as the call asks', fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []

      client.fetchQuery(
        ['n'],
        () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
        { retry: 2, retryDelay: 10 },
      )
      tick(1_000)

      expect(sent).toEqual([0, 10, 20])
    }))

    it('keeps the cached data when the fetch brings the same data', () => {
      client.setQueryData(['n'], { id: 1, tags: ['a'] })

      const cached = client.getQueryData(['n'])

      client.fetchQuery(['n'], () => of({ id: 1, tags: ['a'] }))

      expect(client.getQueryData(['n'])).toBe(cached)
    })

    it('stores the response as is with structuralSharing: false', () => {
      client.setQueryData(['n'], { id: 1, tags: ['a'] })

      const cached = client.getQueryData(['n'])

      client.fetchQuery(['n'], () => of({ id: 1, tags: ['a'] }), {
        structuralSharing: false,
      })

      expect(client.getQueryData(['n'])).not.toBe(cached)
      expect(client.getQueryData(['n'])).toEqual({ id: 1, tags: ['a'] })
    })

    it('keeps the cached data when cancelRefetch refetches the same data', () => {
      client.setQueryData(['n'], { id: 1, tags: ['a'] })

      const cached = client.getQueryData(['n'])

      client.fetchQuery(['n'], () => of({ id: 1, tags: ['a'] }), {
        cancelRefetch: true,
      })

      expect(client.getQueryData(['n'])).toBe(cached)
    })

    it('keeps what a first load brought when cancelRefetch fetches the same data once it lands', fakeAsync(() => {
      const load = new Subject<{ id: number; tags: string[] }>()
      const first = { id: 1, tags: ['a'] }

      client.fetchQuery(['n'], () => load)
      client.fetchQuery(['n'], () => of({ id: 1, tags: ['a'] }), {
        cancelRefetch: true,
      })
      load.next(first)
      load.complete()
      flushMicrotasks()

      expect(client.getQueryData(['n'])).toBe(first)
    }))

    // Only the options it fetches with reach the fetch. An options object
    // built elsewhere, rather than written in the call, may hold other
    // fields too, such as a scroll setting shared with it.
    it('fetches with the options it knows, whatever else its options object holds', fakeAsync(() => {
      const shared = { staleTime: 0, behavior: 'smooth' }
      const fetched = settled(client.fetchQuery(['n'], () => of(1), shared))

      flushMicrotasks()

      // And so does the refetch it asks for with cancelRefetch.
      const refetching = { ...shared, cancelRefetch: true }
      const refetched = settled(
        client.fetchQuery(['n'], () => of(2), refetching),
      )

      flushMicrotasks()

      expect(fetched.value).toBe(1)
      expect(refetched.value).toBe(2)
      expect(client.isFetching()).toBe(0)
    }))

    // A whole definition passed as its options, say: only the options
    // fetchQuery takes reach the fetch, not the definition's initialData, key
    // or queryFn.
    it('takes only its own options from an options object that holds a whole definition', fakeAsync(() => {
      const definition = {
        queryKey: ['other'],
        queryFn: () => of('from the definition'),
        initialData: 'seed',
        staleTime: 60_000,
      }
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const result = settled(client.fetchQuery(['todos'], queryFn, definition))

      flushMicrotasks()

      expect(result.value).toBe('fetched')
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['other'])).toBeUndefined()
    }))

    it("rejects, rather than throwing, when the key can't be hashed", fakeAsync(() => {
      let result: { value?: string; error?: unknown } = {}

      expect(() => {
        result = settled(client.fetchQuery(['todo', 1n], () => of('v1')))
      }).not.toThrow()
      flushMicrotasks()

      expect(result.error).toBeInstanceOf(TypeError)
    }))

    // A server render and whenStable() wait for it as for a component's
    // query, so the data is in the cache by then.
    it('keeps the app busy until the fetch lands, though no component shows the key', fakeAsync(() => {
      const response = new Subject<string>()

      client.fetchQuery(['todos'], () => response)
      expect(appIsStable()).toBe(false)

      response.next('v1')
      response.complete()

      expect(appIsStable()).toBe(true)
      expect(client.getQueryData(['todos'])).toBe('v1')
    }))

    // zone.js counts the app as busy while a timer set in the Angular zone is
    // pending. The query is kept for gcTime once the fetch lands, and that
    // wait mustn't hold the app up.
    it('lets a zone.js app settle once the fetch lands, though no component shows the key', fakeAsync(() => {
      // As a click handler or a route resolver calls it: in the Angular zone.
      TestBed.inject(NgZone).run(() =>
        client.fetchQuery(['todos'], () => of('v1')),
      )

      expect(appIsStable()).toBe(true)
      expect(client.getQueryData(['todos'])).toBe('v1')
    }))

    // The promise it returns: the data as the cache holds it.
    describe('promise', () => {
      it('resolves with the fetched data', fakeAsync(() => {
        const result = settled(client.fetchQuery(['n'], () => of(10)))

        flushMicrotasks()

        expect(result.value).toBe(10)
      }))

      it('resolves with the cached data, without a request, while it is fresh', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(2))

        client.setQueryData(['n'], 1)

        const result = settled(
          client.fetchQuery(['n'], queryFn, { staleTime: Infinity }),
        )

        flushMicrotasks()

        expect(result.value).toBe(1)
        expect(queryFn).not.toHaveBeenCalled()
      }))

      it('waits for the fetch in flight and resolves with its data', fakeAsync(() => {
        const response = new Subject<number>()
        const second = jasmine.createSpy('second')

        client.fetchQuery(['n'], () => response)

        const result = settled(client.fetchQuery(['n'], second))

        flushMicrotasks()
        expect(result).toEqual({})

        response.next(1)
        flushMicrotasks()

        expect(result.value).toBe(1)
        expect(second).not.toHaveBeenCalled()
      }))

      it('resolves with the response of a request the component that started it left', fakeAsync(() => {
        const response = deferred<string>()

        @Component({ template: '' })
        class TodoList {
          readonly todos = injectQuery(() => ({
            queryKey: ['todos'],
            queryFn: () => response.promise,
          }))
        }

        const fixture = TestBed.createComponent(TodoList)

        fixture.detectChanges()

        // A route resolver waits for the list that the page it navigates
        // away from started loading.
        const result = settled(
          client.fetchQuery(['todos'], () => response.promise),
        )

        fixture.destroy()
        response.resolve('a')
        flushMicrotasks()

        expect(result.value).toBe('a')
      }))

      it('resolves with the data as the cache keeps it', fakeAsync(() => {
        client.setQueryData(['n'], { id: 1, tags: ['a'] })

        const cached = client.getQueryData<{ id: number; tags: string[] }>([
          'n',
        ])
        const result = settled(
          client.fetchQuery(['n'], () => of({ id: 1, tags: ['a'] })),
        )

        flushMicrotasks()

        // The response brought the same data, so the cache kept its object,
        // and the promise resolves with that object.
        expect(result.value).toBe(cached)
      }))

      it('rejects with the error of the fetch', fakeAsync(() => {
        const error = new Error('down')
        const result = settled(
          client.fetchQuery(['n'], () => throwError(() => error)),
        )

        flushMicrotasks()

        expect(result.error).toBe(error)
      }))

      it('rejects when the queryFn produces undefined', fakeAsync(() => {
        const result = settled(
          client.fetchQuery(['todo', 3], () => of(undefined)),
        )

        flushMicrotasks()

        expect(result.error).toEqual(
          new Error(
            'Query function for ["todo",3] produced undefined; return null for no data',
          ),
        )
      }))

      it('resolves with the cached data when the fetch is cancelled', fakeAsync(() => {
        client.setQueryData(['n'], 1)

        const result = settled(
          client.fetchQuery(['n'], () => new Subject<number>()),
        )

        client.cancelQueries()
        flushMicrotasks()

        expect(result.value).toBe(1)
      }))

      it('rejects with a CancelledError when the fetch is cancelled before there is data', fakeAsync(() => {
        const result = settled(
          client.fetchQuery(['n'], () => new Subject<number>()),
        )

        client.cancelQueries()
        flushMicrotasks()

        expect(result.error).toBeInstanceOf(CancelledError)
      }))

      it('rejects with a CancelledError once the query is removed, even with data', fakeAsync(() => {
        client.setQueryData(['n'], 1)

        const result = settled(
          client.fetchQuery(['n'], () => new Subject<number>()),
        )

        // E.g. signing out while a refresh is in flight.
        client.removeQueries()
        flushMicrotasks()

        expect(result.error).toBeInstanceOf(CancelledError)
      }))

      it("doesn't surface a failure nobody waits for as an unhandled rejection", fakeAsync(() => {
        // A prefetch that fails: only the query's state tells.
        client.fetchQuery(['n'], () => throwError(() => new Error('down')))

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).not.toThrow()
        expect(client.getQueryCache().get(['n'])?.state().status).toBe('error')
      }))

      it("doesn't surface a failed refetch that cancelRefetch queued and nobody waits for as an unhandled rejection", fakeAsync(() => {
        const load = new Subject<number>()

        client.fetchQuery(['n'], () => load)
        client.fetchQuery(['n'], () => throwError(() => new Error('down')), {
          cancelRefetch: true,
        })

        load.next(1)
        load.complete()

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).not.toThrow()
        expect(client.getQueryCache().get(['n'])?.state().status).toBe('error')
      }))
    })

    describe('on the server', () => {
      beforeEach(() => {
        TestBed.resetTestingModule()
        TestBed.configureTestingModule({
          providers: [
            provideQueryClient(),
            { provide: PLATFORM_ID, useValue: 'server' },
          ],
        })
        client = TestBed.inject(QueryClient)
      })

      // As in the browser: a resolver that waits for the data hears of a
      // failure at once, unless the call asks for retries.
      it('retries a failing fetch only as the call asks', fakeAsync(() => {
        const start = Date.now()
        const sent = { unasked: [] as number[], asked: [] as number[] }
        const failing = (attempts: number[]) => () => {
          attempts.push(Date.now() - start)

          return throwError(() => new Error('down'))
        }

        client.fetchQuery(['unasked'], failing(sent.unasked))
        client.fetchQuery(['asked'], failing(sent.asked), {
          retry: 2,
          retryDelay: 10,
        })
        tick(60_000)

        expect(sent).toEqual({ unasked: [0], asked: [0, 10, 20] })
      }))
    })
  })

  describe('invalidateQueries', () => {
    it('marks matching queries as invalidated', () => {
      client.setQueryData(['todos', 1], 'a')
      client.setQueryData(['todos', 2], 'b')
      client.setQueryData(['other'], 'c')

      client.invalidateQueries({ queryKey: ['todos'] })

      const cache = client.getQueryCache()

      expect(cache.get(['todos', 1])?.state().isInvalidated).toBe(true)
      expect(cache.get(['todos', 2])?.state().isInvalidated).toBe(true)
      expect(cache.get(['other'])?.state().isInvalidated).toBe(false)
    })

    it('invalidates every query when no filter is given', () => {
      client.setQueryData(['todos', 1], 'a')
      client.setQueryData(['other'], 'c')

      client.invalidateQueries()

      const cache = client.getQueryCache()

      expect(cache.get(['todos', 1])?.state().isInvalidated).toBe(true)
      expect(cache.get(['other'])?.state().isInvalidated).toBe(true)
    })

    it('matches only the exact key with exact: true', () => {
      client.setQueryData(['todos'], 'a')
      client.setQueryData(['todos', 1], 'b')

      client.invalidateQueries({ queryKey: ['todos'], exact: true })

      const cache = client.getQueryCache()

      expect(cache.get(['todos'])?.state().isInvalidated).toBe(true)
      expect(cache.get(['todos', 1])?.state().isInvalidated).toBe(false)
    })
  })

  describe('cancelQueries', () => {
    it('cancels in-flight queries matching the filter', () => {
      client.fetchQuery(['todos', 1], () => new Promise<number>(() => {}))
      client.fetchQuery(['other'], () => new Promise<number>(() => {}))
      expect(client.isFetching()).toBe(2)

      client.cancelQueries({ queryKey: ['todos'] })

      expect(client.isFetching()).toBe(1)
      expect(client.isFetching({ queryKey: ['other'] })).toBe(1)
    })

    it('cancels all in-flight queries with no filter', () => {
      client.fetchQuery(['a'], () => new Promise<number>(() => {}))
      client.fetchQuery(['b'], () => new Promise<number>(() => {}))

      client.cancelQueries()

      expect(client.isFetching()).toBe(0)
    })

    it('aborts the signal of the fetch it stops', () => {
      const contexts: QueryFunctionContext[] = []

      client.fetchQuery(['todos'], (context) => {
        contexts.push(context)

        return new Promise<string>(() => {})
      })
      client.cancelQueries({ queryKey: ['todos'] })

      expect(contexts[0].signal.aborted).toBe(true)
    })

    it("doesn't let a request that fails as its signal is aborted fail the fetch it stops", fakeAsync(() => {
      // The key holds data, stale at once, so fetchQuery() refetches it.
      client.setQueryData(['todos'], 'cached')

      const waiting = settled(
        client.fetchQuery(
          ['todos'],
          ({ signal }) =>
            new Observable<string>((subscriber) => {
              signal.addEventListener('abort', () =>
                subscriber.error(new Error('aborted')),
              )
            }),
        ),
      )

      client.cancelQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      // Whoever waits gets what cancelling says: the data the key holds.
      expect(waiting).toEqual({ value: 'cached' })
    }))

    it('puts back the failure count and reason the fetch it stops had changed', fakeAsync(() => {
      const error = new Error('down')

      client.setQueryData(['todos'], 'a')
      client.fetchQuery(['todos'], () => throwError(() => error), {
        retry: 1,
        retryDelay: 100,
      })

      const query = client.getQueryCache().get(['todos'])!

      // The first attempt failed, and the retry is waiting.
      expect(query.state().fetchFailureCount).toBe(1)

      client.cancelQueries({ queryKey: ['todos'] })

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'success',
          data: 'a',
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchStatus: 'idle',
        }),
      )
    }))

    it('keeps the stale mark an invalidation set during the fetch it stops', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      // A prefetch of a key nobody shows is in flight when a change marks the
      // key stale.
      client.setQueryData(['todos'], 'old')
      client.fetchQuery(['todos'], () => new Subject<string>())
      client.invalidateQueries({ queryKey: ['todos'] })
      client.cancelQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      @Component({ template: '' })
      class TodoList {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
        }))
      }

      TestBed.createComponent(TodoList).detectChanges()

      // Still stale, so even a component that keeps data fresh for long
      // fetches it.
      expect(queryFn).toHaveBeenCalledTimes(1)
    }))
  })

  describe('removeQueries', () => {
    it('removes matching queries from the cache', () => {
      client.setQueryData(['todos', 1], 'a')
      client.setQueryData(['todos', 2], 'b')
      client.setQueryData(['other'], 'c')

      client.removeQueries({ queryKey: ['todos'] })

      const cache = client.getQueryCache()

      expect(cache.get(['todos', 1])).toBeUndefined()
      expect(cache.get(['todos', 2])).toBeUndefined()
      expect(cache.get(['other'])).toBeDefined()
    })

    it('removes everything with no filter', () => {
      client.setQueryData(['a'], 1)
      client.setQueryData(['b'], 2)

      client.removeQueries()

      expect(client.getQueryCache().getAll().length).toBe(0)
    })

    it('aborts the signal of a fetch in flight', () => {
      const contexts: QueryFunctionContext[] = []

      client.fetchQuery(['todos'], (context) => {
        contexts.push(context)

        return new Promise<string>(() => {})
      })
      client.removeQueries({ queryKey: ['todos'] })

      expect(contexts[0].signal.aborted).toBe(true)
    })

    // e.g. a list keyed by a status the user hasn't picked yet
    it("doesn't remove a shorter key with a filter that ends in undefined", () => {
      client.setQueryData(['todos'], 'all')
      client.setQueryData(['todos', undefined], 'no status')

      client.removeQueries({ queryKey: ['todos', undefined] })

      const cache = client.getQueryCache()

      expect(cache.get(['todos'])).toBeDefined()
      expect(cache.get(['todos', undefined])).toBeUndefined()
    })
  })

  describe('resetQueries', () => {
    it('puts a query back to how a new one starts', () => {
      client.setQueryData(['todos'], 'a')
      client
        .query({
          queryKey: ['todos'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => undefined)
      client.invalidateQueries({ queryKey: ['todos'] })
      client.resetQueries({ queryKey: ['todos'] })

      expect(client.getQueryState(['todos'])).toEqual({
        data: undefined,
        dataUpdatedAt: 0,
        dataUpdateCount: 0,
        status: 'pending',
        error: null,
        errorUpdatedAt: 0,
        errorUpdateCount: 0,
        fetchStatus: 'idle',
        fetchFailureCount: 0,
        fetchFailureReason: null,
        fetchMeta: null,
        isInvalidated: false,
      })
    })

    it('resets the queries the filter matches, and every query with no filter', () => {
      client.setQueryData(['todos'], 'a')
      client.setQueryData(['todos', 1], 'b')
      client.setQueryData(['user'], 'Ann')

      const held = (): unknown[] =>
        client.getQueriesData({}).map(([, data]) => data)

      client.resetQueries({ queryKey: ['todos'], exact: true })
      expect(held()).toEqual([undefined, 'b', 'Ann'])

      client.resetQueries({ queryKey: ['todos'] })
      expect(held()).toEqual([undefined, undefined, 'Ann'])

      client.resetQueries()
      expect(held()).toEqual([undefined, undefined, undefined])
    })

    it('stops the fetch of a query nobody shows, and whoever waits for it gets a CancelledError', fakeAsync(() => {
      const response = new Subject<string>()
      const waiting = settled(
        client.query({ queryKey: ['todos'], queryFn: () => response }),
      )

      client.resetQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      expect(response.observed).toBe(false)
      expect(waiting.error).toBeInstanceOf(CancelledError)
      expect(client.isFetching()).toBe(0)
    }))

    it('forgets how the data it takes away was merged, so a write merges by the default, as into a new query', () => {
      client.query({
        queryKey: ['todos'],
        queryFn: () => of(['a']),
        structuralSharing: false,
      })
      client.resetQueries({ queryKey: ['todos'] })

      const todos = ['b']

      client.setQueryData(['todos'], todos)
      client.setQueryData(['todos'], ['b'])

      // Equal data keeps its reference, as structuralSharing says by default.
      expect(client.getQueryData<string[]>(['todos'])).toBe(todos)
    })

    it('leaves alone a query that a subscriber removes on hearing of the reset of another one', () => {
      client.setQueryData(['todos'], ['a'])
      client.setQueryData(['user'], 'Ann')

      const user = mountHost(() =>
        injectQuery(() => ({
          queryKey: ['user'],
          queryFn: () => new Subject<string>(),
          enabled: false,
        })),
      )

      client.queryEvents.subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'reset') {
          client.removeQueries({ queryKey: ['user'] })
        }
      })
      client.resetQueries()

      // The component keeps what it shows, as after any removal.
      expect(user.created.data()).toBe('Ann')
    })
  })

  describe('clear', () => {
    it('empties the query cache and the mutation cache', () => {
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn: () => new Subject<string>() })),
      )

      client.setQueryData(['todos'], ['a'])
      client.setQueryData(['user'], 'Ann')
      save.mutate()

      client.clear()

      expect(client.getQueryCache().getAll()).toEqual([])
      expect(client.getQueryData(['todos'])).toBeUndefined()
      expect(client.getMutationCache().getAll()).toEqual([])
      // The run goes on outside the cache, where nothing counts it.
      expect(client.isMutating()).toBe(0)
    })

    it('cancels the fetches in flight, and a fetchQuery() waiting for one rejects with a CancelledError', fakeAsync(() => {
      const response = new Subject<string[]>()
      const result = settled(client.fetchQuery(['todos'], () => response))

      client.clear()
      flushMicrotasks()

      expect(response.observed).toBe(false)
      expect(result.error).toBeInstanceOf(CancelledError)
      expect(client.isFetching()).toBe(0)
    }))

    it('leaves no timer of the removed queries behind', fakeAsync(() => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(throwError(() => new Error('down')))

      // One waits to be collected, the other to try its failed fetch again.
      client.setQueryData(['todos'], ['a'])
      client.fetchQuery(['todo', 1], queryFn, { retry: 3, retryDelay: 1000 })

      client.clear()

      // Nothing is left to run, so flush() has no time to move on.
      expect(flush()).toBe(0)
      expect(queryFn).toHaveBeenCalledTimes(1)
    }))
  })

  // A client provided by an injector of its own goes with that injector: its
  // queries stop, so nothing of theirs keeps the app busy or runs on. A fetch
  // started on the client afterwards still runs, but doesn't keep the app
  // busy either.
  describe('when the injector that provides it is destroyed', () => {
    function provideInChild(): {
      injector: EnvironmentInjector
      child: QueryClient
    } {
      const injector = createEnvironmentInjector(
        [provideQueryClient()],
        TestBed.inject(EnvironmentInjector),
      )

      return { injector, child: injector.get(QueryClient) }
    }

    it('stops the fetches in flight, which no longer keep the app busy', fakeAsync(() => {
      const { injector, child } = provideInChild()
      const response = new Subject<string>()

      child.fetchQuery(['todos'], () => response)
      expect(appIsStable()).toBe(false)

      injector.destroy()

      expect(response.observed).toBe(false)
      expect(appIsStable()).toBe(true)
    }))

    it('leaves no timer of its queries behind', fakeAsync(() => {
      const { injector, child } = provideInChild()

      child.setQueryData(['todos'], ['a'])
      injector.destroy()

      // Nothing is left to run, so flush() has no time to move on.
      expect(flush()).toBe(0)
    }))

    it("doesn't let a fetch started afterwards keep the app busy, and still runs it", fakeAsync(() => {
      const { injector, child } = provideInChild()
      const response = new Subject<string>()
      let data: string | undefined

      // One while its injector was there, answered at once.
      child.fetchQuery(['todos'], () => of('a'))
      injector.destroy()
      child
        .fetchQuery(['todo', 1], () => response)
        .then((value) => (data = value))

      expect(appIsStable()).toBe(true)

      response.next('milk')
      response.complete()
      flushMicrotasks()

      expect(data).toBe('milk')
    }))

    // On the server, Angular tears the app down after each render: it marks
    // the app's injector destroyed first, then destroys the components, so a
    // component's DestroyRef callback runs with the client's injector gone.
    it('runs a fetch a component starts as the whole app is torn down', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('draft'))

      @Component({ selector: 'nsq-draft', template: '' })
      class Draft {
        constructor() {
          const client = inject(QueryClient)

          inject(DestroyRef).onDestroy(() => {
            client.fetchQuery(['draft'], queryFn)
          })
        }
      }

      const host = document.body.appendChild(
        document.createElement('nsq-draft'),
      )
      const app = await createApplication({
        providers: [provideZonelessChangeDetection(), provideQueryClient()],
      })

      app.bootstrap(Draft, host)

      expect(() => app.destroy()).not.toThrow()
      expect(queryFn).toHaveBeenCalledTimes(1)

      host.remove()
    })
  })

  // A route's providers make an environment injector below the app's, which
  // the router never destroys, not even with the app. As the app is torn down,
  // the client's own injector still counts as alive, but what the client
  // reaches through it from the app's injector is gone.
  describe('when the app above the injector that provides it is torn down', () => {
    it('runs a fetch a component starts as the app is torn down', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('draft'))

      @Component({ selector: 'nsq-draft', template: '' })
      class Draft {
        constructor() {
          const client = inject(QueryClient)

          inject(DestroyRef).onDestroy(() => {
            client.fetchQuery(['draft'], queryFn)
          })
        }
      }

      const host = document.body.appendChild(
        document.createElement('nsq-draft'),
      )
      const app = await createApplication({
        providers: [provideZonelessChangeDetection()],
      })
      // Made as the router makes a route's, with the client among its
      // providers.
      const route = createEnvironmentInjector(
        [provideQueryClient()],
        app.injector,
      )
      const draft = createComponent(Draft, {
        environmentInjector: route,
        hostElement: host,
      })

      app.attachView(draft.hostView)

      expect(() => app.destroy()).not.toThrow()
      expect(queryFn).toHaveBeenCalledTimes(1)

      // The router never destroys it; the spec does, to leave nothing behind.
      route.destroy()
      host.remove()
    })
  })

  // A query nobody shows, from a prefetch or written by hand, is removed once
  // it has gone unused for gcTime. A fetch in flight counts as use.
  describe('garbage collection', () => {
    it('removes a prefetched query nobody shows gcTime after its fetch lands', fakeAsync(() => {
      const response = new Subject<string>()

      client.fetchQuery(['todos'], () => response)
      tick(60_000)
      response.next('v1')
      response.complete()

      tick(5 * 60_000 - 1)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it("doesn't remove a query while it fetches, and removes it gcTime after the fetch lands", fakeAsync(() => {
      const response = new Subject<string>()

      client.setQueryData(['todos'], 'v1')
      tick(5 * 60_000 - 1000)
      client.fetchQuery(['todos'], () => response)
      tick(1000)

      expect(client.getQueryData(['todos'])).toBe('v1')

      response.next('v2')
      response.complete()

      expect(client.getQueryData(['todos'])).toBe('v2')

      tick(5 * 60_000 - 1)
      expect(client.getQueryData(['todos'])).toBe('v2')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('keeps data written into a query nobody shows for gcTime after the last write', fakeAsync(() => {
      client.setQueryData(['todos'], 'v1')
      tick(4 * 60_000)
      client.setQueryData(['todos'], 'v2')

      tick(5 * 60_000 - 1)
      expect(client.getQueryData(['todos'])).toBe('v2')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it("doesn't put off removing queries cancelQueries finds nothing to cancel in", fakeAsync(() => {
      client.setQueryData(['todos'], 'v1')
      tick(3 * 60_000)
      client.cancelQueries()
      tick(2 * 60_000)

      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('removes a query nobody shows gcTime after resetQueries stops its fetch', fakeAsync(() => {
      client
        .query({
          queryKey: ['todos'],
          queryFn: () => new Subject<string>(),
        })
        .catch(() => undefined)
      // The fetch in flight keeps the query for longer than gcTime.
      tick(6 * 60_000)
      client.resetQueries()

      tick(5 * 60_000 - 1)
      expect(client.getQueryState(['todos'])).toBeDefined()

      tick(1)
      expect(client.getQueryState(['todos'])).toBeUndefined()
    }))

    it("doesn't put off removing a query that resetQueries finds with no fetch to stop", fakeAsync(() => {
      client.setQueryData(['todos'], 'v1')
      tick(3 * 60_000)
      client.resetQueries()
      tick(2 * 60_000)

      expect(client.getQueryState(['todos'])).toBeUndefined()
    }))

    describe('with a configured gcTime', () => {
      beforeEach(() => {
        TestBed.resetTestingModule()
        TestBed.configureTestingModule({
          providers: [
            provideQueryClient(
              withDefaultOptions({ queries: { gcTime: 1000 } }),
            ),
          ],
        })
        client = TestBed.inject(QueryClient)
      })

      it('removes data written into the cache by hand after it', fakeAsync(() => {
        client.setQueryData(['todos'], 'v1')

        tick(999)
        expect(client.getQueryData(['todos'])).toBe('v1')

        tick(1)
        expect(client.getQueryData(['todos'])).toBeUndefined()
      }))

      it('removes a prefetched query nobody shows after it', fakeAsync(() => {
        client.fetchQuery(['todos'], () => of('v1'))

        tick(999)
        expect(client.getQueryData(['todos'])).toBe('v1')

        tick(1)
        expect(client.getQueryData(['todos'])).toBeUndefined()
      }))

      it('removes a prefetch it cancels that long after the cancel', fakeAsync(() => {
        // The prefetch is slow: it's still in flight when gcTime first runs
        // out.
        client.fetchQuery(['todos'], () => new Subject<string>())
        tick(2000)
        client.cancelQueries({ queryKey: ['todos'] })

        tick(999)
        expect(client.getQueryCache().get(['todos'])).toBeDefined()

        tick(1)
        expect(client.getQueryCache().get(['todos'])).toBeUndefined()
      }))
    })
  })

  // What a subscriber of queryEvents hears: the queries the cache adds and
  // drops, each change of a query's state, and the components that start and
  // stop showing a query.
  describe('queryEvents', () => {
    // An event as a line: its type, then why the query was dropped or how its
    // state changed, then the query's key.
    function lineOf(event: QueryCacheNotifyEvent): string {
      const key = JSON.stringify(event.query.queryKey)

      if (event.type === 'removed') return `removed ${event.reason} ${key}`

      if (event.type === 'updated') {
        return `updated ${event.action.type} ${key}`
      }

      return `${event.type} ${key}`
    }

    // Subscribes to the client's queryEvents: the lines of what it hears from
    // then on.
    function heard(): string[] {
      const lines: string[] = []

      client.queryEvents.subscribe((event) => lines.push(lineOf(event)))

      return lines
    }

    it('reports a query that a component starts to show: added, the component, then its fetch when it starts and when it lands', () => {
      const lines = heard()
      const response = new Subject<string[]>()

      mountHost(() =>
        injectQuery(() => ({ queryKey: ['todos'], queryFn: () => response })),
      )

      expect(lines).toEqual([
        'added ["todos"]',
        'observerAdded ["todos"]',
        'updated fetch ["todos"]',
      ])

      response.next(['a'])

      expect(lines.at(-1)).toBe('updated success ["todos"]')
    })

    it('reports a query that query() brings: added, then its fetch', () => {
      const lines = heard()

      client.query({ queryKey: ['todos'], queryFn: () => of(['a']) })

      expect(lines).toEqual([
        'added ["todos"]',
        'updated fetch ["todos"]',
        'updated success ["todos"]',
      ])
    })

    it('reports a fetch that replaces one in flight, with its own meta', () => {
      client.setQueryData(['todos'], ['a'])
      void client.fetchQuery(['todos'], () => new Subject<string[]>(), {
        meta: { by: 'first' },
      })

      const fetches: unknown[] = []

      client.queryEvents.subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'fetch') return

        fetches.push(event.query.meta)
      })
      void client.fetchQuery(['todos'], () => new Subject<string[]>(), {
        meta: { by: 'second' },
        cancelRefetch: true,
      })

      expect(fetches).toEqual([{ by: 'second' }])
    })

    it('reports a first load that ends before the refetch queued during it starts, whether it lands or fails', fakeAsync(() => {
      const todos = new Subject<string[]>()
      const user = new Subject<string>()

      client
        .query({ queryKey: ['todos'], queryFn: () => todos })
        .catch(() => {})
      client.query({ queryKey: ['user'], queryFn: () => user }).catch(() => {})
      // Queued: each first load ends before its refetch starts.
      void client.fetchQuery(['todos'], () => new Subject<string[]>(), {
        cancelRefetch: true,
      })
      void client.fetchQuery(['user'], () => new Subject<string>(), {
        cancelRefetch: true,
      })

      const lines = heard()

      todos.next(['a'])
      user.error(new Error('down'))
      flushMicrotasks()

      expect(lines).toEqual([
        'updated success ["todos"]',
        'updated fetch ["todos"]',
        'updated failed ["user"]',
        'updated error ["user"]',
        'updated fetch ["user"]',
      ])
    }))

    it('reports a reset and the fetch after it, and nothing for the fetch that it stops', () => {
      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => new Subject<string[]>(),
        })),
      )

      const lines = heard()

      client.resetQueries()

      expect(lines).toEqual([
        'updated reset ["todos"]',
        'updated fetch ["todos"]',
      ])
    })

    // Such as one that keeps a copy of the queries with that meta.
    it('hands a subscriber the meta of the latest fetch along with a reset', () => {
      client.query({
        queryKey: ['todos'],
        queryFn: () => of(['a']),
        meta: { persist: true },
      })

      const metas: unknown[] = []

      client.queryEvents.subscribe((event) => metas.push(event.query.meta))
      client.resetQueries()

      expect(metas).toEqual([{ persist: true }])
    })

    it('reports data that comes without a fetch as success: a write of setQueryData() or setQueriesData(), and the seed of initialData', () => {
      const lines = heard()

      client.setQueryData(['todos'], ['a'])
      client.setQueriesData<string[]>({ queryKey: ['todos'] }, (todos) => [
        ...(todos ?? []),
        'b',
      ])
      client.query({
        queryKey: ['settings'],
        queryFn: () => of('dark'),
        initialData: 'light',
        staleTime: Infinity,
      })

      expect(lines).toEqual([
        'added ["todos"]',
        'updated success ["todos"]',
        'updated success ["todos"]',
        'added ["settings"]',
        'updated success ["settings"]',
      ])
    })

    it('reports a fetch that fails: each failed attempt, the last one too, then the error', fakeAsync(() => {
      const attempts: Array<Subject<string>> = []
      const changes: string[] = []

      client.queryEvents.subscribe((event) => {
        if (event.type !== 'updated') return

        changes.push(
          `${event.action.type} ${event.query.state.fetchFailureCount}`,
        )
      })
      client
        .query({
          queryKey: ['todos'],
          queryFn: () => {
            const attempt = new Subject<string>()

            attempts.push(attempt)

            return attempt
          },
          retry: 1,
          retryDelay: 10,
        })
        .catch(() => {})

      attempts[0].error(new Error('first'))
      tick(10)
      attempts[1].error(new Error('last'))

      expect(changes).toEqual(['fetch 0', 'failed 1', 'failed 2', 'error 2'])
    }))

    it('reports an invalidation, then the refetch that it starts for a component that shows the query', () => {
      const responses: Array<Subject<string[]>> = []

      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => {
            const response = new Subject<string[]>()

            responses.push(response)

            return response
          },
        })),
      )
      responses[0].next(['a'])

      const lines = heard()

      client.invalidateQueries({ queryKey: ['todos'] })

      expect(lines).toEqual([
        'updated invalidate ["todos"]',
        'updated fetch ["todos"]',
      ])
    })

    it("doesn't report an invalidation of a query that's marked stale already", () => {
      client.setQueryData(['todos'], ['a'])

      const lines = heard()

      client.invalidateQueries({ queryKey: ['todos'] })
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(lines).toEqual(['updated invalidate ["todos"]'])
    })

    it('reports an invalidation made while the query fetches', () => {
      client.setQueryData(['todos'], ['a'])
      void client.fetchQuery(['todos'], () => new Subject<string[]>())

      const lines = heard()

      void client.invalidateQueries({
        queryKey: ['todos'],
        refetchType: 'none',
      })

      expect(lines).toEqual(['updated invalidate ["todos"]'])
    })

    it('reports an invalidation of a query whose fetch failed: its mark outlives the error', () => {
      client
        .query({
          queryKey: ['todos'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => {})

      const lines = heard()

      // The failure marks the query stale until it's back in success; the
      // invalidation marks it beyond that, such as for a next page that an
      // infinite list adds.
      void client.invalidateQueries({
        queryKey: ['todos'],
        refetchType: 'none',
      })

      expect(lines).toEqual(['updated invalidate ["todos"]'])
    })

    it("reports the cancel of a fetch whose request runs on: a Promise that doesn't read the signal", fakeAsync(() => {
      client.setQueryData(['todos'], ['a'])
      void client.fetchQuery(['todos'], () => new Promise<string[]>(() => {}))

      const lines = heard()

      client.cancelQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      expect(lines).toEqual(['updated cancel ["todos"]'])
    }))

    it('reports a fetch that cancelQueries() stops as cancel, and nothing for a query with no fetch in flight', () => {
      client
        .query({ queryKey: ['todos'], queryFn: () => new Subject<string[]>() })
        .catch(() => {})
      client.setQueryData(['user'], 'Ann')

      const lines = heard()

      client.cancelQueries()

      expect(lines).toEqual(['updated cancel ["todos"]'])
    })

    it('reports a query that gc drops, with gc as the reason', fakeAsync(() => {
      client.setQueryData(['todos'], ['a'])

      const lines = heard()

      tick(5 * 60_000)

      expect(lines).toEqual(['removed gc ["todos"]'])
    }))

    it('reports the queries that removeQueries() drops, with it as the reason', () => {
      client.setQueryData(['todos', 1], 'a')
      client.setQueryData(['todos', 2], 'b')
      client.setQueryData(['user'], 'Ann')

      const lines = heard()

      client.removeQueries({ queryKey: ['todos'] })

      expect(lines).toEqual([
        'removed removeQueries ["todos",1]',
        'removed removeQueries ["todos",2]',
      ])
    })

    it('reports each query that removeQueries() drops once, even when a subscriber drops one of them first', () => {
      client.setQueryData(['todos', 1], 'a')
      client.setQueryData(['todos', 2], 'b')

      const lines = heard()

      // Drops the second list as soon as the first one goes.
      client.queryEvents.subscribe((event) => {
        if (event.type !== 'removed' || event.query.queryKey[1] !== 1) return

        client.removeQueries({ queryKey: ['todos', 2] })
      })
      client.removeQueries({ queryKey: ['todos'] })

      expect(lines).toEqual([
        'removed removeQueries ["todos",1]',
        'removed removeQueries ["todos",2]',
      ])
    })

    it('reports a query dropped while it fetches as removed, with no cancel of its fetch before', () => {
      client
        .query({ queryKey: ['todos'], queryFn: () => new Subject<string[]>() })
        .catch(() => {})

      const lines = heard()

      client.removeQueries({ queryKey: ['todos'] })

      expect(lines).toEqual(['removed removeQueries ["todos"]'])
    })

    it('tells a subscriber of a removal once the cache no longer holds the query, whatever removed it', fakeAsync(() => {
      const held: unknown[] = []

      client.queryEvents.subscribe((event) => {
        if (event.type !== 'removed') return

        held.push(client.getQueryState(event.query.queryKey))
      })
      client.setQueryData(['gc'], 'a')
      tick(5 * 60_000)
      client.setQueryData(['removed'], 'b')
      client.removeQueries({ queryKey: ['removed'] })
      client.setQueryData(['cleared'], 'c')
      client.clear()

      expect(held).toEqual([undefined, undefined, undefined])
    }))

    it('reports each query that clear() drops, with it as the reason', () => {
      client.setQueryData(['todos'], ['a'])
      client.setQueryData(['user'], 'Ann')

      const lines = heard()

      client.clear()

      expect(lines).toEqual([
        'removed clear ["todos"]',
        'removed clear ["user"]',
      ])
    })

    it('drops and reports one query at a time on clear(), so what a subscriber does to the next one comes in order', () => {
      client.setQueryData(['user'], 'Ann')
      client.setQueryData(['settings'], 'dark')

      const lines = heard()

      // Puts the default back as soon as the user goes.
      client.queryEvents.subscribe((event) => {
        if (event.type !== 'removed' || event.query.queryKey[0] !== 'user') {
          return
        }

        client.setQueryData(['settings'], 'light')
      })
      client.clear()

      expect(lines).toEqual([
        'removed clear ["user"]',
        'updated success ["settings"]',
        'removed clear ["settings"]',
      ])
      expect(client.getQueryData(['settings'])).toBeUndefined()
    })

    it('reports nothing more of a query that the cache dropped, such as a component that stops showing it', () => {
      const { fixture } = mountHost(() =>
        injectQuery(() => ({ queryKey: ['todos'], queryFn: () => of(['a']) })),
      )
      const lines = heard()

      client.clear()
      fixture.destroy()

      // The component left the query that clear() dropped: one that a
      // subscriber couldn't tell from a new query under the key.
      expect(lines).toEqual(['removed clear ["todos"]'])
    })

    it('reports each component that starts or stops showing a query, not only the first and the last', () => {
      const response = new Subject<string[]>()
      const show = (): ReturnType<typeof mountHost> =>
        mountHost(() =>
          injectQuery(() => ({ queryKey: ['todos'], queryFn: () => response })),
        )
      const lines: string[] = []

      client.queryEvents.subscribe((event) => {
        if (
          event.type !== 'observerAdded' &&
          event.type !== 'observerRemoved'
        ) {
          return
        }

        lines.push(lineOf(event))
      })

      const first = show()
      const second = show()

      first.fixture.destroy()
      second.fixture.destroy()

      expect(lines).toEqual([
        'observerAdded ["todos"]',
        'observerAdded ["todos"]',
        'observerRemoved ["todos"]',
        'observerRemoved ["todos"]',
      ])
    })

    it('reports a component that moves to another key, and one that goes away while its fetch is in flight, which stops it', () => {
      const responses: Array<Subject<string>> = []
      const queryFn = (): Subject<string> => {
        const response = new Subject<string>()

        responses.push(response)

        return response
      }
      const { fixture, value: id } = mountHost(
        (id) => injectQuery(() => ({ queryKey: ['todo', id()], queryFn })),
        1,
      )

      responses[0].next('milk')

      const lines = heard()

      id.set(2)
      fixture.detectChanges()

      expect(lines).toEqual([
        'added ["todo",2]',
        'observerRemoved ["todo",1]',
        'observerAdded ["todo",2]',
        'updated fetch ["todo",2]',
      ])

      lines.length = 0
      fixture.destroy()

      // Nobody waits for the fetch of the second key any more.
      expect(lines).toEqual([
        'observerRemoved ["todo",2]',
        'updated cancel ["todo",2]',
      ])
    })

    it("reports the fetch of an infinite list's next page, with its direction in the state", () => {
      const api = server()
      const { created: list } = mountHost(() =>
        injectInfiniteQuery(() => listOptions(api)),
      )
      const fetches: unknown[] = []

      client.queryEvents.subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'fetch') {
          fetches.push(event.query.state.fetchMeta)
        }
      })
      list.fetchNextPage()

      expect(fetches).toEqual([{ fetchMore: { direction: 'forward' } }])
    })

    it("holds the query as the change left it, with the meta of the query's latest fetch, and a later change doesn't alter it", () => {
      const events: QueryCacheNotifyEvent[] = []
      const response = new Subject<string[]>()

      client.queryEvents.subscribe((event) => events.push(event))
      client
        .query({
          queryKey: ['todos'],
          queryFn: () => response,
          meta: { source: 'prefetch' },
        })
        .catch(() => {})
      response.next(['a'])

      expect(events.map(lineOf)).toEqual([
        'added ["todos"]',
        'updated fetch ["todos"]',
        'updated success ["todos"]',
      ])

      const [added, fetching, landed] = events

      // Created before any fetch of it, so with no meta.
      expect(added.query.state).toEqual(
        jasmine.objectContaining({ status: 'pending', fetchStatus: 'idle' }),
      )
      expect(added.query.meta).toBeUndefined()
      // The data has landed since, but the event still shows the fetch.
      expect(fetching.query.state).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          fetchStatus: 'fetching',
          data: undefined,
        }),
      )
      expect(fetching.query.meta).toEqual({ source: 'prefetch' })
      expect(landed.query).toEqual({
        queryKey: ['todos'],
        queryHash: '["todos"]',
        state: jasmine.objectContaining({
          status: 'success',
          fetchStatus: 'idle',
          data: ['a'],
        }),
        meta: { source: 'prefetch' },
      })
    })

    it('tells a subscriber of a write before setQueryData() returns, with the cache as the write left it', () => {
      let returned = false
      const reads: unknown[] = []

      client.queryEvents.subscribe((event) => {
        if (event.type !== 'updated') return

        reads.push(
          returned,
          client.getQueryData(['todos']),
          client.getQueryState(['todos']) === event.query.state,
        )
      })
      client.setQueryData(['todos'], ['a'])
      returned = true

      expect(reads).toEqual([false, ['a'], true])
    })

    it("doesn't make a component's query depend on what a subscriber reads", () => {
      const filter = signal('all')
      const lines: string[] = []

      // A subscriber that reads a signal of the app on each event.
      client.queryEvents.subscribe((event) =>
        lines.push(`${lineOf(event)} ${filter()}`),
      )

      const { fixture } = mountHost(() =>
        injectQuery(() => ({ queryKey: ['todos'], queryFn: () => of(['a']) })),
      )
      const before = [...lines]

      filter.set('done')
      fixture.detectChanges()

      // The component neither shows the query anew nor fetches it again.
      expect(lines).toEqual(before)
    })

    it("doesn't let a subscriber that throws undo the change, or keep it from the others", fakeAsync(() => {
      const error = new Error('subscriber failed')
      const reported: unknown[] = []
      const onUnhandledError = rxjsConfig.onUnhandledError

      // RxJS reports the error on its own, apart from the change: caught here.
      rxjsConfig.onUnhandledError = (thrown) => reported.push(thrown)

      const throwing = client.queryEvents.subscribe(() => {
        throw error
      })

      try {
        const lines = heard()

        client.setQueryData(['todos'], ['a'])
        tick()

        expect(client.getQueryData(['todos'])).toEqual(['a'])
        expect(lines).toEqual(['added ["todos"]', 'updated success ["todos"]'])
        expect(reported).toEqual([error, error])
      } finally {
        // Gone before fakeAsync runs the gc timer at the end of the spec,
        // whose removed event it would throw on.
        throwing.unsubscribe()
        rxjsConfig.onUnhandledError = onUnhandledError
      }
    }))

    it('completes once the injector that provides the client is destroyed, with no removed event for the queries that go with it', () => {
      const injector = createEnvironmentInjector(
        [provideQueryClient()],
        TestBed.inject(EnvironmentInjector),
      )
      const child = injector.get(QueryClient)
      const lines: string[] = []
      let completed = false

      child.setQueryData(['todos'], ['a'])
      child.queryEvents.subscribe({
        next: (event) => lines.push(lineOf(event)),
        complete: () => (completed = true),
      })

      injector.destroy()

      expect(completed).toBe(true)
      expect(lines).toEqual([])
    })

    it("doesn't make the request of a fetch that a subscriber cancels on hearing of its start", fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(['a']))

      client.queryEvents.subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'fetch') {
          client.cancelQueries({ queryKey: ['todos'] })
        }
      })

      const result = settled(client.query({ queryKey: ['todos'], queryFn }))

      flushMicrotasks()

      expect(queryFn).not.toHaveBeenCalled()
      expect(result.error).toBeInstanceOf(CancelledError)
      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          fetchStatus: 'idle',
          data: undefined,
        }),
      )
    }))

    it('makes only the request of the fetch that a subscriber puts in place of one on hearing of its start', () => {
      const responses: Array<Subject<string>> = []
      const queryFn = jasmine.createSpy('queryFn').and.callFake(() => {
        const response = new Subject<string>()

        responses.push(response)

        return response
      })

      mountHost(() => injectQuery(() => ({ queryKey: ['todos'], queryFn })))
      responses[0].next('a')
      queryFn.calls.reset()

      let replaced = false

      // Refetches the query as soon as a refetch of it starts, once.
      client.queryEvents.subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'fetch') return
        if (replaced) return

        replaced = true
        void client.refetchQueries({ queryKey: ['todos'] })
      })
      void client.refetchQueries({ queryKey: ['todos'] })

      expect(queryFn).toHaveBeenCalledTimes(1)

      responses.at(-1)?.next('b')

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({ data: 'b', fetchStatus: 'idle' }),
      )
    })

    it('tells a subscriber of a new query once the cache holds it, so a write into it on hearing of it stays', () => {
      const statuses: unknown[] = []

      // Restores what an earlier visit stored, as a persister would.
      client.queryEvents.subscribe((event) => {
        if (event.type !== 'added') return

        statuses.push(client.getQueryState(event.query.queryKey)?.status)
        client.setQueryData(event.query.queryKey, 'stored')
      })

      const { created: todos } = mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => new Subject<string>(),
          staleTime: Infinity,
        })),
      )

      expect(statuses).toEqual(['pending'])
      expect(todos.data()).toBe('stored')
    })

    it('tells a subscriber of a component that starts showing a query once it counts as shown, so a refetch then is made for it', () => {
      client.setQueryData(['todos'], ['a'])

      const lines = heard()

      // Refreshes a query as soon as a component shows it.
      client.queryEvents.subscribe((event) => {
        if (event.type !== 'observerAdded') return

        void client.refetchQueries({ queryKey: event.query.queryKey })
      })
      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => new Subject<string[]>(),
          staleTime: Infinity,
        })),
      )

      expect(lines).toEqual([
        'observerAdded ["todos"]',
        'updated fetch ["todos"]',
      ])
    })

    it('keeps a write made during a fetch in place when a subscriber cancels the fetch on hearing of the write', () => {
      client
        .query({ queryKey: ['todos'], queryFn: () => new Subject<string[]>() })
        .catch(() => {})
      client.queryEvents.subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success') {
          client.cancelQueries({ queryKey: ['todos'] })
        }
      })

      client.setQueryData(['todos'], ['a'])

      expect(client.getQueryState(['todos'])).toEqual(
        jasmine.objectContaining({
          status: 'success',
          fetchStatus: 'idle',
          data: ['a'],
        }),
      )
    })
  })

  // What a subscriber of mutationEvents hears: the runs that mutate() makes
  // and the cache drops, each change of a run's state, and the components that
  // start and stop showing a run.
  describe('mutationEvents', () => {
    // An event as a line: its type, then why the run was dropped or how its
    // state changed, then the run's variables, once it has them.
    function lineOf(event: MutationCacheNotifyEvent): string {
      const { variables } = event.mutation.state
      const run = variables === undefined ? '' : ` ${JSON.stringify(variables)}`

      if (event.type === 'removed') return `removed ${event.reason}${run}`

      if (event.type === 'updated') {
        return `updated ${event.action.type}${run}`
      }

      return `${event.type}${run}`
    }

    // Subscribes to the client's mutationEvents: the lines of what it hears
    // from then on.
    function heard(): string[] {
      const lines: string[] = []

      client.mutationEvents.subscribe((event) => lines.push(lineOf(event)))

      return lines
    }

    // A mutationFn whose every write waits until the spec answers it, by its
    // variables.
    function heldWrites(): {
      mutationFn: (title: string) => Subject<string>
      answer: (title: string) => void
    } {
      const writes = new Map<string, Subject<string>>()

      return {
        mutationFn: (title) => {
          const write = new Subject<string>()

          writes.set(title, write)

          return write
        },
        answer: (title) => writes.get(title)?.next(`saved ${title}`),
      }
    }

    it('reports a run that mutate() makes: added, the component, then the run when it starts and when it lands', () => {
      const { mutationFn, answer } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn })),
      )
      const lines = heard()

      save.mutate('milk')

      expect(lines).toEqual([
        'added',
        'observerAdded',
        'updated pending "milk"',
      ])

      answer('milk')

      expect(lines.at(-1)).toBe('updated success "milk"')
    })

    it('reports the context that onMutate gives as another pending', () => {
      const { mutationFn } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({
          mutationFn,
          onMutate: (title: string) => ({ optimistic: title }),
        })),
      )
      const changes: unknown[] = []

      client.mutationEvents.subscribe((event) => {
        if (event.type !== 'updated') return

        changes.push([event.action.type, event.mutation.state.context])
      })
      save.mutate('milk')

      expect(changes).toEqual([
        ['pending', undefined],
        ['pending', { optimistic: 'milk' }],
      ])
    })

    it('reports a run that waits in its scope as pending, and as pending again once its turn comes', fakeAsync(() => {
      const { mutationFn, answer } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn, scope: { id: 'list-1' } })),
      )
      const changes: unknown[] = []

      save.mutate('milk')
      client.mutationEvents.subscribe((event) => {
        if (event.type !== 'updated') return

        const { variables, isPaused } = event.mutation.state

        changes.push([event.action.type, variables, isPaused])
      })
      save.mutate('bread')
      expect(changes).toEqual([['pending', 'bread', true]])

      answer('milk')
      flushMicrotasks()
      expect(changes.slice(1)).toEqual([
        ['success', 'milk', false],
        ['pending', 'bread', false],
      ])
    }))

    it('reports a write that fails: each failed attempt, the last one too, then the error', fakeAsync(() => {
      const attempts: Array<Subject<string>> = []
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({
          mutationFn: () => {
            const attempt = new Subject<string>()

            attempts.push(attempt)

            return attempt
          },
          retry: 1,
          retryDelay: 10,
        })),
      )
      const changes: string[] = []

      client.mutationEvents.subscribe((event) => {
        if (event.type !== 'updated') return

        changes.push(
          `${event.action.type} ${event.mutation.state.failureCount}`,
        )
      })
      save.mutate()
      attempts[0].error(new Error('first'))
      tick(10)
      attempts[1].error(new Error('last'))

      expect(changes).toEqual(['pending 0', 'failed 1', 'failed 2', 'error 2'])
    }))

    it('reports a run that the next mutate() or reset() lets go, and drops it with gc as the reason once it is done', () => {
      const { mutationFn, answer } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn })),
      )

      save.mutate('milk')

      const lines = heard()

      // Still in flight, so it stays in the cache until it lands.
      save.mutate('bread')
      answer('milk')

      expect(lines).toEqual([
        'observerRemoved "milk"',
        'added',
        'observerAdded',
        'updated pending "bread"',
        'updated success "milk"',
        'removed gc "milk"',
      ])

      lines.length = 0
      answer('bread')
      save.reset()

      expect(lines).toEqual([
        'updated success "bread"',
        'observerRemoved "bread"',
        'removed gc "bread"',
      ])
    })

    it('reports a component that goes away while its run is in flight, and drops the run once it lands', () => {
      const { mutationFn, answer } = heldWrites()
      const { fixture, created: save } = mountHost(() =>
        injectMutation(() => ({ mutationFn })),
      )

      save.mutate('milk')

      const lines = heard()

      fixture.destroy()
      answer('milk')

      expect(lines).toEqual([
        'observerRemoved "milk"',
        'updated success "milk"',
        'removed gc "milk"',
      ])
    })

    it('reports a component that moves to another key: the run of the key before is let go', () => {
      const { mutationFn, answer } = heldWrites()
      const {
        fixture,
        created: save,
        value: id,
      } = mountHost(
        (id) =>
          injectMutation(() => ({ mutationKey: ['todo', id()], mutationFn })),
        1,
      )

      save.mutate('milk')
      answer('milk')

      const lines = heard()

      id.set(2)
      fixture.detectChanges()

      expect(lines).toEqual(['observerRemoved "milk"', 'removed gc "milk"'])
    })

    it("reports each run that clear() drops, with it as the reason, and doesn't report a run in flight then as removed again once it lands", () => {
      const writes = heldWrites()
      const done = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn: writes.mutationFn })),
      )
      const inFlight = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn: writes.mutationFn })),
      )

      done.mutate('milk')
      writes.answer('milk')
      inFlight.mutate('bread')

      const lines = heard()

      client.clear()
      // reset() lets the run go, so it would leave the cache once it lands,
      // but clear() has dropped it already.
      inFlight.reset()
      writes.answer('bread')

      expect(lines).toEqual([
        'removed clear "milk"',
        'removed clear "bread"',
        'observerRemoved "bread"',
        'updated success "bread"',
      ])
    })

    it('drops and reports on clear() a run that a subscriber starts while it drops the queries', () => {
      const { mutationFn } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn })),
      )

      client.setQueryData(['todos'], ['a'])
      // Sends a write as soon as the list goes.
      client.queryEvents.subscribe((event) => {
        if (event.type === 'removed') save.mutate('milk')
      })

      const lines = heard()

      client.clear()

      expect(lines).toEqual([
        'added',
        'observerAdded',
        'updated pending "milk"',
        'removed clear "milk"',
      ])
      expect(client.getMutationCache().getAll()).toEqual([])
    })

    it("tells a subscriber of a run's removal once the cache no longer holds it, whatever removed it", () => {
      const { mutationFn, answer } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn })),
      )
      const left: number[] = []

      client.mutationEvents.subscribe((event) => {
        if (event.type !== 'removed') return

        left.push(client.getMutationCache().getAll().length)
      })
      save.mutate('milk')
      answer('milk')
      save.reset()
      save.mutate('bread')
      client.clear()

      expect(left).toEqual([0, 0])
    })

    it("reports no component for the runs that it starts once it's destroyed", () => {
      const { mutationFn } = heldWrites()
      const { fixture, created: save } = mountHost(() =>
        injectMutation(() => ({ mutationFn })),
      )

      fixture.destroy()

      const lines = heard()

      save.mutate('milk')
      save.mutate('bread')

      expect(lines).toEqual([
        'added',
        'updated pending "milk"',
        'added',
        'updated pending "bread"',
      ])
    })

    it("holds the run as the change left it, with its key and meta, and a later change doesn't alter it", () => {
      const { mutationFn, answer } = heldWrites()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({
          mutationKey: ['todos', 'add'],
          mutationFn,
          meta: { source: 'form' },
        })),
      )
      const events: MutationCacheNotifyEvent[] = []

      client.mutationEvents.subscribe((event) => events.push(event))
      save.mutate('milk')
      answer('milk')

      expect(events.map(lineOf)).toEqual([
        'added',
        'observerAdded',
        'updated pending "milk"',
        'updated success "milk"',
      ])

      const [added, , pending, landed] = events

      expect(added.mutation).toEqual({
        state: jasmine.objectContaining({ status: 'idle' }),
        meta: { source: 'form' },
        mutationKey: ['todos', 'add'],
      })
      // The write has landed since, but the event still shows it pending.
      expect(pending.mutation.state).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          variables: 'milk',
          data: undefined,
        }),
      )
      expect(landed.mutation.state).toEqual(
        jasmine.objectContaining({
          status: 'success',
          variables: 'milk',
          data: 'saved milk',
        }),
      )
    })

    it('completes once the injector that provides the client is destroyed, and a run that lands afterwards reports nothing', () => {
      const injector = createEnvironmentInjector(
        [provideQueryClient()],
        TestBed.inject(EnvironmentInjector),
      )
      const child = injector.get(QueryClient)
      const { mutationFn, answer } = heldWrites()
      const save = injectMutation(() => ({ mutationFn }), { injector })
      const lines: string[] = []
      let completed = false

      save.mutate('milk')
      child.mutationEvents.subscribe({
        next: (event) => lines.push(lineOf(event)),
        complete: () => (completed = true),
      })

      injector.destroy()
      answer('milk')

      expect(completed).toBe(true)
      expect(lines).toEqual([])
    })
  })

  describe('isFetching', () => {
    it('returns 0 when nothing is fetching', () => {
      expect(client.isFetching()).toBe(0)
    })

    it('counts queries currently in flight', () => {
      // A promise that never settles keeps the query in the fetching state.
      client.fetchQuery(['n'], () => new Promise<number>(() => {}))

      expect(client.isFetching()).toBe(1)
      expect(client.isFetching({ queryKey: ['other'] })).toBe(0)
    })
  })

  describe('isMutating', () => {
    it('counts the pending runs whose key matches the filters', () => {
      const cache = client.getMutationCache()

      for (const mutationKey of [
        ['todos', 'update'],
        ['todos'],
        ['users'],
        undefined,
      ]) {
        cache
          .build<number, Error, void, unknown>({
            ...noRetry,
            mutationKey,
            mutationFn: () => new Subject<number>(),
          })
          .execute()
      }

      // A run that's done counts no more, though a component still shows it.
      const saved = cache.build<number, Error, void, unknown>({
        ...noRetry,
        mutationKey: ['todos'],
        mutationFn: () => of(1),
      })

      saved.addObserver()
      saved.execute()

      expect(client.isMutating()).toBe(4)
      expect(client.isMutating({ mutationKey: ['todos'] })).toBe(2)
      expect(client.isMutating({ mutationKey: ['todos'], exact: true })).toBe(1)
    })
  })

  // An effect that calls the client should depend only on what it reads
  // itself. What the call reads to do its job, the cache or a query's state,
  // mustn't become a dependency of the effect, or the call repeats whenever
  // that changes.
  describe('called in an effect', () => {
    it('fetchQuery prefetches the next page once, not once per response', () => {
      const page = signal(1)
      const responses: Array<Subject<string>> = []
      const fetchPage = jasmine
        .createSpy<(page: number) => Subject<string>>('fetchPage')
        .and.callFake(() => {
          const response = new Subject<string>()

          responses.push(response)

          return response
        })
      const { fixture } = inEffect(() => {
        const next = page() + 1

        client.fetchQuery(['todos', next], () => fetchPage(next))
      })

      // Answer the latest request, three times over: an answer mustn't send
      // the request again.
      for (let i = 0; i < 3; i++) {
        responses.at(-1)?.next('page')
        responses.at(-1)?.complete()
        fixture.detectChanges()
      }

      expect(fetchPage.calls.allArgs()).toEqual([[2]])

      page.set(2)
      fixture.detectChanges()

      expect(fetchPage.calls.allArgs()).toEqual([[2], [3]])
    })

    it("fetchQuery doesn't make the effect depend on the query or on what queryFn reads", () => {
      const version = signal(1)
      const { fixture, runs } = inEffect(() =>
        client.fetchQuery(['todos'], () => of(version()), {
          staleTime: Infinity,
        }),
      )

      // The call itself updated the query: fetching, then success.
      expect(runs()).toBe(1)

      version.set(2)
      fixture.detectChanges()

      expect(runs()).toBe(1)
    })

    it("setQueryData runs an updater once, and doesn't track what it reads", () => {
      const step = signal(1)
      const { fixture, runs } = inEffect(() =>
        client.setQueryData<number>(['count'], (count = 0) => count + step()),
      )

      expect(runs()).toBe(1)
      expect(client.getQueryData(['count'])).toBe(1)

      step.set(2)
      fixture.detectChanges()

      expect(runs()).toBe(1)
      expect(client.getQueryData(['count'])).toBe(1)
    })

    it("setQueryData doesn't make the effect depend on the data it updates", () => {
      client.setQueryData(['count'], 0)

      const { fixture, runs } = inEffect(() =>
        client.setQueryData<number>(['count'], (count = 0) => count + 1),
      )

      expect(runs()).toBe(1)
      expect(client.getQueryData(['count'])).toBe(1)

      client.setQueryData(['count'], 100)
      fixture.detectChanges()

      expect(runs()).toBe(1)
      expect(client.getQueryData(['count'])).toBe(100)
    })

    it("getQueryData doesn't re-run the effect when the data changes", () => {
      const seen: unknown[] = []

      client.setQueryData(['todos'], ['a'])

      const { fixture } = inEffect(() =>
        seen.push(client.getQueryData(['todos'])),
      )

      client.setQueryData(['todos'], ['a', 'b'])
      fixture.detectChanges()

      expect(seen).toEqual([['a']])
    })

    it("getQueryState doesn't re-run the effect when the query's state changes", () => {
      const seen: unknown[] = []

      client.setQueryData(['todos'], ['a'])

      const { fixture } = inEffect(() =>
        seen.push(client.getQueryState(['todos'])),
      )

      client.setQueryData(['todos'], ['a', 'b'])
      fixture.detectChanges()

      // One run, and the state it read stays as it read it.
      expect(seen).toEqual([jasmine.objectContaining({ data: ['a'] })])
    })

    it("getQueriesData doesn't re-run the effect as the data changes or queries enter the cache", () => {
      const seen: unknown[] = []

      client.setQueryData(['todos', 'list', 'done'], ['a'])

      const { fixture } = inEffect(() =>
        seen.push(client.getQueriesData({ queryKey: ['todos'] })),
      )

      client.setQueryData(['todos', 'list', 'done'], ['a', 'b'])
      client.setQueryData(['todos', 'list', 'open'], ['c'])
      fixture.detectChanges()

      expect(seen).toEqual([[[['todos', 'list', 'done'], ['a']]]])
    })

    it("setQueriesData runs the updater once for each match, and doesn't make the effect depend on what it reads or writes", () => {
      const step = signal(1)

      client.setQueryData(['count', 'a'], 0)
      client.setQueryData(['count', 'b'], 10)

      const { fixture, runs } = inEffect(() =>
        client.setQueriesData<number>({ queryKey: ['count'] }, (count) =>
          count === undefined ? undefined : count + step(),
        ),
      )

      step.set(2)
      client.setQueryData(['count', 'c'], 100)
      fixture.detectChanges()

      expect(runs()).toBe(1)
      expect(client.getQueryData(['count', 'a'])).toBe(1)
      expect(client.getQueryData(['count', 'b'])).toBe(11)
    })

    it("invalidateQueries doesn't re-run the effect when another query enters the cache", () => {
      client.setQueryData(['todos'], ['a'])

      const { fixture, runs } = inEffect(() =>
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      // Fresh data clears the mark; only another invalidation sets it again.
      client.setQueryData(['todos'], ['a', 'b'])
      client.setQueryData(['user'], 'Ann')
      fixture.detectChanges()

      expect(runs()).toBe(1)
      expect(client.getQueryCache().get(['todos'])?.state().isInvalidated).toBe(
        false,
      )
    })

    it("refetchQueries doesn't re-run the effect as queries enter the cache or refetch", () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(['a']))

      @Component({ template: '' })
      class TodoList {
        readonly todos = injectQuery(() => ({ queryKey: ['todos'], queryFn }))
      }

      TestBed.createComponent(TodoList).detectChanges()

      const { fixture, runs } = inEffect(() =>
        client.refetchQueries({ queryKey: ['todos'] }),
      )

      client.setQueryData(['user'], 'Ann')
      fixture.detectChanges()

      expect(runs()).toBe(1)
      // On mount, and once for the effect.
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it("cancelQueries doesn't cancel a fetch that starts after it", () => {
      const { fixture } = inEffect(() =>
        client.cancelQueries({ queryKey: ['todos'] }),
      )

      client.fetchQuery(['todos'], () => new Subject<string[]>())
      fixture.detectChanges()

      expect(client.isFetching({ queryKey: ['todos'] })).toBe(1)
    })

    it("removeQueries doesn't remove an entry created after it", () => {
      const { fixture } = inEffect(() =>
        client.removeQueries({ queryKey: ['todos'] }),
      )

      client.setQueryData(['todos'], ['a'])
      fixture.detectChanges()

      expect(client.getQueryData(['todos'])).toEqual(['a'])
    })

    it("resetQueries doesn't re-run the effect as queries enter the cache or load again", () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(['a']))

      @Component({ template: '' })
      class TodoList {
        readonly todos = injectQuery(() => ({ queryKey: ['todos'], queryFn }))
      }

      TestBed.createComponent(TodoList).detectChanges()

      const { fixture, runs } = inEffect(() =>
        client.resetQueries({ queryKey: ['todos'] }),
      )

      client.setQueryData(['user'], 'Ann')
      fixture.detectChanges()

      expect(runs()).toBe(1)
      // On mount, and once for the effect.
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it("clear doesn't remove an entry created after it", () => {
      const { fixture } = inEffect(() => client.clear())

      client.setQueryData(['todos'], ['a'])
      fixture.detectChanges()

      expect(client.getQueryData(['todos'])).toEqual(['a'])
    })

    it("isFetching doesn't re-run the effect as fetches start and settle", () => {
      const response = new Subject<string[]>()
      const seen: number[] = []
      const { fixture } = inEffect(() => seen.push(client.isFetching()))

      client.fetchQuery(['todos'], () => response)
      fixture.detectChanges()
      response.next(['a'])
      response.complete()
      fixture.detectChanges()

      expect(seen).toEqual([0])
    })

    it("isMutating doesn't re-run the effect as mutations start and settle", () => {
      const response = new Subject<string>()
      const save = TestBed.runInInjectionContext(() =>
        injectMutation(() => ({ mutationFn: () => response })),
      )
      const seen: number[] = []
      const { fixture } = inEffect(() => seen.push(client.isMutating()))

      save.mutate()
      fixture.detectChanges()
      response.next('saved')
      response.complete()
      fixture.detectChanges()

      expect(seen).toEqual([0])
    })

    it("a tab return or a reconnect fired in the effect doesn't make it depend on what the refetch reads", () => {
      @Component({ template: '' })
      class Host {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => of(['a']),
        }))
      }

      TestBed.createComponent(Host).detectChanges()
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })

      try {
        // Each event refetches the stale list, which of() answers at once:
        // the query changes while the effect runs.
        const { runs } = inEffect(() => {
          document.dispatchEvent(new Event('visibilitychange'))
          window.dispatchEvent(new Event('online'))
        })

        expect(runs()).toBe(1)
      } finally {
        Reflect.deleteProperty(document, 'visibilityState')
      }
    })
  })
})
