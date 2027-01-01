import {
  Component,
  type DoCheck,
  type EnvironmentProviders,
  ErrorHandler,
  Injector,
  NgZone,
  type OnInit,
  PLATFORM_ID,
  type Provider,
  type Signal,
  type WritableSignal,
  effect,
  input,
  provideZonelessChangeDetection,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core'
import {
  type ComponentFixture,
  TestBed,
  fakeAsync,
  flush,
  flushMicrotasks,
  tick,
} from '@angular/core/testing'
import {
  type Observable,
  EMPTY,
  map,
  of,
  Subject,
  throwError,
  timer,
} from 'rxjs'

import { mountHost } from '../../spec-helpers/host'
import {
  goOfflineAndBack,
  leaveAndComeBack,
  pinVisible,
  restoreVisibility,
  setVisibility,
} from '../../spec-helpers/page-events'
import { settled } from '../../spec-helpers/promises'
import { appIsStable } from '../../spec-helpers/stability'
import { withDefaultOptions } from '../features/with-default-options'
import { CancelledError } from './cancelled-error'
import { injectQuery } from './inject-query'
import { keepPreviousData } from './keep-previous-data'
import { provideQueryClient } from './provider'
import { QueryClient } from './query-client'
import type {
  DefaultQueryOptions,
  QueryFunctionContext,
  QueryKey,
  QueryMeta,
  QueryOptions,
  QueryResult,
  QuerySnapshot,
} from './types'
import { type Deferred, deferred } from './utils'

// Mounts injectQuery in a host component, as mountHost() mounts anything:
// its options may read the host's input.required `value`. Returns the result,
// the parent's `value` signal and the fixture.
function mount<TData, TError = Error, TValue = number, TSelected = TData>(
  optionsFn: (value: Signal<TValue>) => QueryOptions<TData, TError, TSelected>,
  value?: TValue,
): {
  fixture: ComponentFixture<unknown>
  result: QueryResult<TSelected, TError>
  value: WritableSignal<TValue>
} {
  const mounted = mountHost(
    (hostValue: Signal<TValue>) =>
      injectQuery<TData, TError, TSelected>(() => optionsFn(hostValue)),
    value,
  )

  return {
    fixture: mounted.fixture,
    result: mounted.created,
    value: mounted.value,
  }
}

// Mounts `count` hosts side by side, like several components on one page
// showing the same thing. Each gets `value` through its own input.required
// binding, so a key built from it puts them all on one query. Returns their
// results in template order, and the fixture.
function mountMany<TData, TError = Error, TValue = number>(
  count: number,
  optionsFn: (value: Signal<TValue>) => QueryOptions<TData, TError>,
  value?: TValue,
): {
  fixture: ComponentFixture<unknown>
  results: Array<QueryResult<TData, TError>>
} {
  @Component({ selector: 'app-host', template: '' })
  class Host {
    readonly value = input.required<TValue>()
    readonly result = injectQuery<TData, TError>(() => optionsFn(this.value))
  }

  @Component({
    imports: [Host],
    template: `
      @for (host of hosts; track $index) {
        <app-host [value]="value()" />
      }
    `,
  })
  class Parent {
    readonly hosts = Array.from({ length: count })
    readonly value = signal(value as TValue)
    readonly children = viewChildren(Host)
  }

  const fixture = TestBed.createComponent(Parent)

  fixture.detectChanges()

  return {
    fixture,
    results: fixture.componentInstance.children().map((host) => host.result),
  }
}

// A queryFn whose requests stay in flight until answered by hand. Every call
// is a new request; one the query cancels is unsubscribed, so it no longer
// counts as in flight. resolve() answers the latest request, and fail()
// fails it.
function requests<T>(): {
  queryFn: jasmine.Spy<() => Observable<T>>
  inFlight: () => number
  cancelled: () => number
  resolve: (value: T) => void
  fail: (error: Error) => void
} {
  const subjects: Array<Subject<T>> = []
  const answered = new Set<Subject<T>>()
  const queryFn = jasmine
    .createSpy<() => Observable<T>>('queryFn')
    .and.callFake(() => {
      const subject = new Subject<T>()

      subjects.push(subject)

      return subject
    })

  return {
    queryFn,
    inFlight: () => subjects.filter((subject) => subject.observed).length,
    cancelled: () =>
      subjects.filter((subject) => !subject.observed && !answered.has(subject))
        .length,
    resolve: (value) => {
      const subject = subjects.at(-1)!

      answered.add(subject)
      subject.next(value)
      subject.complete()
    },
    fail: (error) => {
      const subject = subjects.at(-1)!

      answered.add(subject)
      subject.error(error)
    },
  }
}

// A queryFn whose requests return promises answered by hand: requests[n]
// settles the n-th request sent. Unlike an Observable, a promise can't be
// aborted: a request the query lets go of still runs to the end.
function promiseRequests<T>(): {
  queryFn: jasmine.Spy<(...args: unknown[]) => Promise<T>>
  requests: Array<Deferred<T>>
} {
  const requests: Array<Deferred<T>> = []
  const queryFn = jasmine
    .createSpy<(...args: unknown[]) => Promise<T>>('queryFn')
    .and.callFake(() => {
      const request = deferred<T>()

      requests.push(request)

      return request.promise
    })

  return { queryFn, requests }
}

// A queryFn whose requests are made as fetch() makes them with the signal it
// is handed: aborting the signal rejects the request with an AbortError.
// requests[n] settles the n-th request sent, made with signals[n].
function fetchRequests<T>(): {
  queryFn: (context: QueryFunctionContext) => Promise<T>
  requests: Array<Deferred<T>>
  signals: AbortSignal[]
} {
  const requests: Array<Deferred<T>> = []
  const signals: AbortSignal[] = []

  return {
    queryFn: ({ signal }) => {
      const request = deferred<T>()

      signal.addEventListener('abort', () =>
        request.reject(new DOMException('Aborted', 'AbortError')),
      )
      requests.push(request)
      signals.push(signal)

      return request.promise
    },
    requests,
    signals,
  }
}

// A queryFn whose requests take `latency` ms each. `starts` records when each
// request was sent, in ms since timed() was called. Call it inside fakeAsync.
function timed(latency: number): {
  queryFn: jasmine.Spy<() => Observable<number>>
  starts: number[]
} {
  const start = Date.now()
  const starts: number[] = []
  const queryFn = jasmine
    .createSpy<() => Observable<number>>('queryFn')
    .and.callFake(() => {
      starts.push(Date.now() - start)

      return timer(latency).pipe(map(() => starts.length))
    })

  return { queryFn, starts }
}

// Advances fake time in 10 ms steps and runs change detection after each,
// as an app does after every task. An effect only sees a state change once
// change detection runs.
function elapse(
  ms: number,
  ...fixtures: Array<ComponentFixture<unknown>>
): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 10) {
    tick(10)
    fixtures.forEach((fixture) => fixture.detectChanges())
  }
}

// A row of a list, for the specs that seed a detail query from a cached list
// or look the detail up in one.
type Todo = { id: number; title: string }

describe('injectQuery', () => {
  let client: QueryClient

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideQueryClient()] })
    client = TestBed.inject(QueryClient)
  })

  // Polling waits while the page is hidden, so the specs mustn't depend on
  // what the test runner's window does. A spec hides the page itself.
  beforeEach(pinVisible)
  afterEach(restoreVisibility)

  // Replaces the client every spec starts with by one with these providers.
  function reprovide(
    ...providers: Array<Provider | EnvironmentProviders>
  ): void {
    TestBed.resetTestingModule()
    TestBed.configureTestingModule({ providers })
    client = TestBed.inject(QueryClient)
  }

  // Puts data under `key`, as an earlier visit or a prefetch leaves it.
  function cache(key: QueryKey = ['todos']): void {
    client.setQueryData(key, 'cached')
  }

  // Fails a fetch of `key`, as a prefetch that fails leaves the query: in
  // 'error', with the data it had, if any, and the `meta` of the fetch.
  function failFetch(key: QueryKey = ['todos'], meta?: QueryMeta): void {
    client
      .query({
        queryKey: key,
        queryFn: () => throwError(() => new Error('down')),
        meta,
      })
      .catch(() => undefined)
  }

  // A queryFn that answers each request at once.
  function answers(): jasmine.Spy<() => Observable<string>> {
    return jasmine.createSpy('queryFn').and.returnValue(of('fresh'))
  }

  it('resolves a synchronous queryFn to success', () => {
    const { result } = mount(() => ({
      queryKey: ['a'],
      queryFn: () => of(42),
    }))

    expect(result.status()).toBe('success')
    expect(result.data()).toBe(42)
    expect(result.isSuccess()).toBe(true)
    expect(result.isFetching()).toBe(false)
    expect(result.isLoading()).toBe(false)
  })

  it('exposes loading state while the first fetch is in flight', fakeAsync(() => {
    const subject = new Subject<number>()
    const { result } = mount(() => ({
      queryKey: ['a'],
      queryFn: () => subject,
    }))

    expect(result.isPending()).toBe(true)
    expect(result.isLoading()).toBe(true)
    expect(result.isFetching()).toBe(true)
    expect(result.data()).toBeUndefined()

    subject.next(1)
    subject.complete()
    tick()

    expect(result.isLoading()).toBe(false)
    expect(result.isSuccess()).toBe(true)
    expect(result.data()).toBe(1)
  }))

  it('surfaces errors', () => {
    const err = new Error('boom')
    const { result } = mount<number>(() => ({
      queryKey: ['a'],
      queryFn: () => throwError(() => err),
      retry: false,
    }))

    expect(result.status()).toBe('error')
    expect(result.isError()).toBe(true)
    expect(result.error()).toBe(err)
  })

  it('exposes failureCount and failureReason after retries', fakeAsync(() => {
    const err = new Error('nope')
    const { result } = mount<number>(() => ({
      queryKey: ['f'],
      queryFn: () => throwError(() => err),
      retry: 2,
      retryDelay: () => 10,
    }))

    tick(100)

    expect(result.isError()).toBe(true)
    expect(result.failureCount()).toBe(3) // retry: 2 -> 3 attempts
    expect(result.failureReason()).toBe(err)
  }))

  it('passes the attempt index and its error to retry and retryDelay', fakeAsync(() => {
    const errors = [new Error('first'), new Error('second')]
    const queryFn = jasmine.createSpy('queryFn').and.returnValues(
      throwError(() => errors[0]),
      throwError(() => errors[1]),
      of('ok'),
    )
    const retry = jasmine.createSpy('retry').and.returnValue(true)
    const retryDelay = jasmine.createSpy('retryDelay').and.returnValue(10)
    const { result } = mount<string>(() => ({
      queryKey: ['f'],
      queryFn,
      retry,
      retryDelay,
    }))

    tick(100)

    // The index counts the retries made before this one: 0 for the first.
    expect(retry.calls.allArgs()).toEqual([
      [0, errors[0]],
      [1, errors[1]],
    ])
    expect(retryDelay.calls.allArgs()).toEqual([
      [0, errors[0]],
      [1, errors[1]],
    ])
    expect(result.data()).toBe('ok')
  }))

  it('shows the last failed attempt in failureCount and failureReason while the next one runs', fakeAsync(() => {
    const errors = [new Error('first'), new Error('second')]
    const { queryFn, fail, resolve } = requests<string>()
    const { result } = mount(() => ({
      queryKey: ['f'],
      queryFn,
      retry: 2,
      retryDelay: 10,
    }))

    fail(errors[0])
    tick(10)

    // The retry is in flight: the failure before it still shows.
    expect(result.failureCount()).toBe(1)
    expect(result.failureReason()).toBe(errors[0])

    fail(errors[1])
    tick(10)

    expect(result.failureCount()).toBe(2)
    expect(result.failureReason()).toBe(errors[1])

    resolve('ok')

    expect(result.data()).toBe('ok')
    expect(result.failureCount()).toBe(0)
    expect(result.failureReason()).toBeNull()
  }))

  it('goes on counting the attempts of a fetch that retries while data is written by hand', fakeAsync(() => {
    const errors = [new Error('first'), new Error('second')]
    const { queryFn, fail } = requests<string>()
    const { result } = mount(() => ({
      queryKey: ['f'],
      queryFn,
      retry: 2,
      retryDelay: 10,
    }))

    fail(errors[0])
    tick(10)
    client.setQueryData(['f'], 'written')

    // The write shows, and the fetch that it didn't end keeps its count.
    expect(result.data()).toBe('written')
    expect(result.failureCount()).toBe(1)
    expect(result.failureReason()).toBe(errors[0])

    fail(errors[1])
    tick(10)

    expect(result.failureCount()).toBe(2)
    expect(result.failureReason()).toBe(errors[1])
  }))

  it('keeps the failures of the latest fetch when data is written by hand after it', () => {
    const error = new Error('down')
    const { queryFn, fail } = requests<string>()
    const { result } = mount(() => ({
      queryKey: ['f'],
      queryFn,
      retry: false,
    }))

    fail(error)
    client.setQueryData(['f'], 'written')

    // The write clears the error that the query shows, not what its fetch
    // went through.
    expect(result.error()).toBeNull()
    expect(result.failureCount()).toBe(1)
    expect(result.failureReason()).toBe(error)
  })

  it('keeps the failures of the latest fetch when initialData seeds the query after it', () => {
    const error = new Error('down')
    const { queryFn, fail } = requests<string>()

    mount(() => ({ queryKey: ['f'], queryFn, retry: false }))
    fail(error)

    const { result } = mount(() => ({
      queryKey: ['f'],
      queryFn,
      retry: false,
      initialData: 'seed',
      staleTime: Infinity,
    }))

    expect(result.data()).toBe('seed')
    expect(result.failureCount()).toBe(1)
    expect(result.failureReason()).toBe(error)
  })

  it('keeps the failures of a fetch that data was written during, once that fetch is cancelled', fakeAsync(() => {
    const error = new Error('first')
    const { queryFn, fail, resolve } = requests<string>()
    const { result } = mount(() => ({
      queryKey: ['f'],
      queryFn,
      retry: 1,
      retryDelay: 10,
    }))

    resolve('a')
    void result.refetch()
    fail(error)
    client.setQueryData(['f'], 'written')
    client.cancelQueries({ queryKey: ['f'] })

    // Back to how it was once the write was made: the written data, and the
    // failure of the fetch that it was made during.
    expect(result.data()).toBe('written')
    expect(result.status()).toBe('success')
    expect(result.failureCount()).toBe(1)
    expect(result.failureReason()).toBe(error)
  }))

  it('uses the first value of a stream and lets go of it', () => {
    const stream = new Subject<string>()
    const { fixture, result } = mount(() => ({
      queryKey: ['f'],
      queryFn: () => stream,
    }))

    stream.next('first')
    fixture.detectChanges()
    stream.next('second')
    fixture.detectChanges()

    expect(result.data()).toBe('first')
    expect(stream.observed).toBe(false)
  })

  it('fails at once, without a retry, when the stream completes empty', fakeAsync(() => {
    const queryFn = jasmine.createSpy('queryFn').and.returnValue(EMPTY)
    const { result } = mount<string>(() => ({
      queryKey: ['f'],
      queryFn,
      retry: 1,
      retryDelay: 10,
    }))

    expect(result.isError()).toBe(true)

    tick(10)

    expect(queryFn).toHaveBeenCalledTimes(1)
  }))

  // A detail looked up in a list that lacks it. undefined means "no data",
  // so a query can't hold it as data, while it can hold null.
  describe('a lookup that finds nothing', () => {
    const todos: Todo[] = [{ id: 1, title: 'Buy milk' }]

    it('fails the query when it gives undefined', () => {
      const { result } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => of(todos.find((todo) => todo.id === id())),
        }),
        3,
      )

      expect(result.isError()).toBe(true)
      expect(result.error()?.message).toBe(
        'Query function for ["todo",3] produced undefined; return null for no data',
      )
    })

    it('shows null as data', () => {
      const { result } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => of(todos.find((todo) => todo.id === id()) ?? null),
        }),
        3,
      )

      expect(result.isSuccess()).toBe(true)
      expect(result.data()).toBeNull()
    })
  })

  // The response is in, but the query can't take it: the stream completed
  // empty, it gave undefined, or the structuralSharing function threw. The
  // fetch fails without a retry, and that counts as a failure, as a failed
  // request does: failureReason() is the error() the fetch ends with.
  describe('a response the query fails on', () => {
    const todos: Todo[] = [{ id: 1, title: 'Buy milk' }]

    it('counts a stream that completes empty as one failure', fakeAsync(() => {
      const { result } = mount<string>(() => ({
        queryKey: ['f'],
        queryFn: () => EMPTY,
        retry: 1,
        retryDelay: 10,
      }))

      tick(10)

      expect(result.error()?.message).toBe(
        'Query function for ["f"] completed without emitting a value',
      )
      expect(result.failureCount()).toBe(1)
      expect(result.failureReason()).toBe(result.error())
    }))

    it('counts undefined as one failure', fakeAsync(() => {
      const { result } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => of(todos.find((todo) => todo.id === id())),
          retry: 1,
          retryDelay: 10,
        }),
        3,
      )

      tick(10)

      expect(result.error()?.message).toBe(
        'Query function for ["todo",3] produced undefined; return null for no data',
      )
      expect(result.failureCount()).toBe(1)
      expect(result.failureReason()).toBe(result.error())
    }))

    it('counts a structuralSharing function that throws as one failure', fakeAsync(() => {
      const error = new Error('cannot merge')
      const { fixture, result } = mount(() => ({
        queryKey: ['todos'],
        queryFn: () => of([...todos]),
        retry: 1,
        retryDelay: 10,
        // There's something to merge with from the second fetch on.
        structuralSharing: (oldData, newData) => {
          if (oldData) throw error

          return newData
        },
      }))

      result.refetch()
      tick(10)
      fixture.detectChanges()

      expect(result.error()).toBe(error)
      expect(result.failureCount()).toBe(1)
      expect(result.failureReason()).toBe(error)
    }))

    it('counts a retry that gives undefined as one more failure', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValues(
        throwError(() => new Error('down')),
        of(todos.find((todo) => todo.id === 3)),
      )
      const { result } = mount<Todo | undefined>(() => ({
        queryKey: ['todo', 3],
        queryFn,
        retry: 2,
        retryDelay: 10,
      }))

      tick(20)

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.error()?.message).toBe(
        'Query function for ["todo",3] produced undefined; return null for no data',
      )
      expect(result.failureCount()).toBe(2)
      expect(result.failureReason()).toBe(result.error())
    }))

    // The response failed another query, the one fetched for it: this
    // query's queryFn just passes that failure on, and is retried as any
    // failure is.
    it("retries a failure its queryFn passes on from another query's fetch", fakeAsync(() => {
      const user = jasmine
        .createSpy<() => Observable<string>>('user')
        .and.returnValues(EMPTY, of('ann'))
      const projects = jasmine
        .createSpy<() => Promise<string[]>>('projects')
        .and.callFake(() =>
          client.fetchQuery(['me'], user).then((me) => [`${me}'s project`]),
        )
      const { result } = mount(() => ({
        queryKey: ['projects'],
        queryFn: projects,
        retry: 1,
        retryDelay: 10,
      }))

      tick(10)
      flushMicrotasks()

      expect(projects).toHaveBeenCalledTimes(2)
      expect(result.data()).toEqual(["ann's project"])
    }))
  })

  describe('enabled', () => {
    it('does not fetch while disabled', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { result } = mount(() => ({
        queryKey: ['e'],
        queryFn,
        enabled: false,
      }))

      expect(queryFn).not.toHaveBeenCalled()
      expect(result.isPending()).toBe(true)
      expect(result.data()).toBeUndefined()
      // Pending, but not loading: nothing is in flight, so a spinner on
      // isLoading() doesn't spin forever while the query waits.
      expect(result.isFetching()).toBe(false)
      expect(result.isLoading()).toBe(false)
    })

    it('fetches once it becomes enabled', () => {
      const enabled = signal(false)
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { fixture, result } = mount(() => ({
        queryKey: ['e'],
        queryFn,
        enabled: enabled(),
      }))

      expect(queryFn).not.toHaveBeenCalled()

      enabled.set(true)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.isSuccess()).toBe(true)
      expect(result.data()).toBe(1)
    })

    // enabled governs automatic fetching only: refetch() is an explicit
    // instruction, which fetch-on-demand relies on.
    it('fetches on refetch() while disabled', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { result } = mount(() => ({
        queryKey: ['e'],
        queryFn,
        enabled: false,
      }))

      result.refetch()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe(1)
    })

    // A function is asked at each moment the query would fetch on its own,
    // with the query as it is then. Its answer turning true fetches nothing
    // by itself.
    describe('as a function of the query', () => {
      // A query that failed stays failed until the user retries.
      const unlessFailed = ({ state }: QuerySnapshot): boolean =>
        state.status !== 'error'

      it("doesn't fetch a query that failed, with data or without, when a component starts showing it", () => {
        cache(['todos', 'old'])
        failFetch(['todos', 'old'])
        failFetch(['todos', 'new'])

        const queryFn = answers()
        const old = mount(() => ({
          queryKey: ['todos', 'old'],
          queryFn,
          enabled: unlessFailed,
        }))
        const created = mount(() => ({
          queryKey: ['todos', 'new'],
          queryFn,
          enabled: unlessFailed,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(old.result.data()).toBe('cached')
        expect(old.result.isRefetchError()).toBe(true)
        expect(old.result.isEnabled()).toBe(false)
        expect(created.result.isLoadingError()).toBe(true)
        expect(created.result.isEnabled()).toBe(false)
      })

      it("doesn't fetch a failed key that a key switch comes back to", () => {
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake((id: number) =>
            id === 1 ? throwError(() => new Error('down')) : of(`todo ${id}`),
          )
        const { fixture, result, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn: () => queryFn(id()),
            retry: false,
            enabled: unlessFailed,
          }),
          1,
        )

        // Todo 1 is new, so the function lets it load, and it fails.
        expect(result.isError()).toBe(true)

        value.set(2)
        fixture.detectChanges()
        value.set(1)
        fixture.detectChanges()

        expect(queryFn.calls.allArgs()).toEqual([[1], [2]])
        expect(result.isError()).toBe(true)
      })

      it("doesn't refetch on an invalidation while the function says no, and does once it says yes", () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: unlessFailed,
        }))

        void client.invalidateQueries({ queryKey: ['todos'] })
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()

        // The user retries, and the list loads.
        void result.refetch()
        fixture.detectChanges()
        void client.invalidateQueries({ queryKey: ['todos'] })
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it("doesn't refetch on focus while the function says no, and does once it says yes", () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: unlessFailed,
        }))

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()

        void result.refetch()
        fixture.detectChanges()
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it("doesn't refetch on reconnect while the function says no, and does once it says yes", () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: unlessFailed,
        }))

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()

        void result.refetch()
        fixture.detectChanges()
        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it('stops polling while the function says no, and polls again once a refetch() lands', fakeAsync(() => {
        let calls = 0
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() =>
            ++calls === 2
              ? throwError(() => new Error('down'))
              : of(`v${calls}`),
          )
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
          refetchInterval: 100,
          enabled: unlessFailed,
        }))

        // The first load lands, and the first poll fails.
        elapse(100, fixture)

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(result.isError()).toBe(true)

        elapse(300, fixture)

        expect(queryFn).toHaveBeenCalledTimes(2)

        void result.refetch()
        fixture.detectChanges()
        elapse(100, fixture)

        // The refetch, and a poll 100 ms after it landed.
        expect(queryFn).toHaveBeenCalledTimes(4)

        fixture.destroy()
      }))

      it('asks the function with the query that the component shows: its key and its hash, its state, and the meta of its latest fetch', () => {
        failFetch(['todos'], { source: 'prefetch' })

        const enabled = jasmine.createSpy('enabled').and.returnValue(false)

        mount(() => ({ queryKey: ['todos'], queryFn: answers(), enabled }))

        expect(enabled).toHaveBeenCalledWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'prefetch' },
        })
      })

      it("follows the answer in isEnabled(), and fetches nothing when the query's state turns it to yes", () => {
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: unlessFailed,
        }))

        expect(result.isEnabled()).toBe(false)

        // Data written over the failed query: it isn't failed any more, and
        // the data is stale at once.
        client.setQueryData(['todos'], 'written')
        fixture.detectChanges()

        expect(result.isEnabled()).toBe(true)
        expect(queryFn).not.toHaveBeenCalled()
      })

      // Were the function tracked like the signals that the options read,
      // the success would turn it to yes, and the data, stale at once, would
      // be fetched again.
      it('fetches on refetch() while the function says no, and sends no second request once that lands', () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: unlessFailed,
        }))

        void result.refetch()
        fixture.detectChanges()

        expect(result.isSuccess()).toBe(true)
        expect(result.isEnabled()).toBe(true)
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('fetches stale data once a change of the options turns the answer to yes', () => {
        cache()

        const ready = signal(false)
        const queryFn = answers()
        const { fixture } = mount(() => {
          const isReady = ready()

          return {
            queryKey: ['todos'],
            queryFn,
            enabled: ({ state }) => isReady && state.status !== 'error',
          }
        })

        expect(queryFn).not.toHaveBeenCalled()

        ready.set(true)
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('fetches stale data once options that gave false give a function that lets the query fetch', () => {
        cache()

        const ready = signal(false)
        const queryFn = answers()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: ready() ? unlessFailed : false,
        }))

        expect(queryFn).not.toHaveBeenCalled()

        ready.set(true)
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("doesn't fetch when the options change after the query's state turned the answer to yes", () => {
        failFetch()

        const revision = signal(0)
        const queryFn = answers()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          meta: { revision: revision() },
          // A new function each time the options change, which says what
          // the one before says.
          enabled: ({ state }) => state.status !== 'error',
        }))

        client.setQueryData(['todos'], 'written')
        fixture.detectChanges()
        revision.set(1)
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()
      })

      it('follows a signal that the function reads in isEnabled(), while its turn to yes fetches nothing until something asks, such as an invalidation', () => {
        cache()

        const allowed = signal(false)
        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: () => allowed(),
        }))

        expect(result.isEnabled()).toBe(false)

        allowed.set(true)
        fixture.detectChanges()

        expect(result.isEnabled()).toBe(true)
        expect(queryFn).not.toHaveBeenCalled()

        void client.invalidateQueries({ queryKey: ['todos'] })
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("counts a function that throws as one that says no, so an invalidation still refetches the other queries, and doesn't throw", () => {
        let broken = false
        const own = answers()
        const other = answers()

        mount(() => ({
          queryKey: ['todos', 1],
          queryFn: own,
          enabled: () => {
            if (broken) throw new Error('bug')

            return true
          },
        }))
        mount(() => ({ queryKey: ['todos', 2], queryFn: other }))
        // A bug that shows only later, such as once the data it reads is gone.
        broken = true

        expect(() => {
          void client.invalidateQueries({ queryKey: ['todos'] })
        }).not.toThrow()
        expect(own).toHaveBeenCalledTimes(1)
        expect(other).toHaveBeenCalledTimes(2)
      })

      it('goes by the entry that brings a removed key back, with isEnabled() and polling following its state', fakeAsync(() => {
        failFetch()

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchInterval: 100,
          enabled: unlessFailed,
        }))

        expect(result.isEnabled()).toBe(false)

        // The failed query goes, and a write brings the key back while the
        // options stay as they are: the component moves to the new entry.
        client.removeQueries({ queryKey: ['todos'] })
        client.setQueryData(['todos'], 'written')
        fixture.detectChanges()

        expect(result.data()).toBe('written')
        expect(result.isEnabled()).toBe(true)

        elapse(100, fixture)

        expect(queryFn).toHaveBeenCalledTimes(1)

        fixture.destroy()
      }))

      // As TanStack does: only false holds the query back. Code without
      // strict null checks may give undefined where the types say boolean.
      it('lets the query fetch on any answer but false, so isEnabled() stays a boolean', () => {
        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          // What `() => this.user?.active` gives while there's no user.
          enabled: () => undefined as unknown as boolean,
        }))

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.isEnabled()).toBe(true)
      })
    })
  })

  describe('refetch / invalidate', () => {
    it('refetch() forces a fetch past staleTime', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { result } = mount(() => ({
        queryKey: ['r'],
        queryFn,
        staleTime: Infinity,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      // refetch() forces staleTime: 0, so the cached data must read as stale —
      // advance the clock past the last updatedAt for that to hold.
      tick(1)
      result.refetch()

      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it('refetches when the query is invalidated', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { fixture } = mount(() => ({
        queryKey: ['i'],
        queryFn,
        staleTime: Infinity,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      client.invalidateQueries({ queryKey: ['i'] })
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('a data change alone does not re-trigger the fetch effect', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { fixture } = mount(() => ({
        queryKey: ['nl'],
        queryFn,
        staleTime: Infinity,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      // Writing data updates state but must not wake the fetch effect.
      client.setQueryData(['nl'], 99)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('sends one request for a refetch() made in an effect', fakeAsync(() => {
      const { queryFn } = timed(100)
      const online = signal(false)
      let runs = 0

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery(() => ({ queryKey: ['todos'], queryFn }))

        constructor() {
          // Refetches once the connection is back. Stopped after 20 runs, so
          // a loop fails the expectation rather than change detection.
          effect(() => {
            runs++

            if (runs > 20) return

            if (online()) this.result.refetch()
          })
        }
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()
      elapse(100, fixture)
      online.set(true)
      fixture.detectChanges()
      elapse(100, fixture)

      // One on mount, one for the reconnect.
      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it("does not make an effect that calls refetch() track the query's options", fakeAsync(() => {
      const { queryFn } = timed(100)
      const online = signal(false)
      const page = signal(1)
      let runs = 0

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery(() => ({
          queryKey: ['todos', page()],
          queryFn,
        }))

        constructor() {
          // Refetches once the connection is back. Stopped after 20 runs, so
          // a loop fails the expectation rather than change detection.
          effect(() => {
            runs++

            if (runs > 20) return

            if (online()) this.result.refetch()
          })
        }
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()
      elapse(100, fixture)
      online.set(true)
      fixture.detectChanges()
      elapse(100, fixture)
      page.set(2)
      fixture.detectChanges()
      elapse(100, fixture)

      // On mount and for the reconnect: the next page is the query's to load,
      // not a reason for the effect to refetch.
      expect(runs).toBe(2)
      // Page 1 on mount and for the reconnect, then page 2.
      expect(queryFn).toHaveBeenCalledTimes(3)
    }))

    // refetch() resolves with the data and the error the signals hold once
    // its fetch settles, or, with throwOnError, rejects if that fetch fails
    // or stops with no data to give.
    describe('refetch() promise', () => {
      it('resolves once the response lands, with its data and no error', fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(result.refetch())

        flushMicrotasks()
        expect(refetched).toEqual({})

        resolve('b')
        flushMicrotasks()

        expect(refetched.value).toEqual({ data: 'b', error: null })
      }))

      it('resolves with the error instead of rejecting', fakeAsync(() => {
        const error = new Error('down')
        let fail = false
        const { result } = mount(() => ({
          queryKey: ['r'],
          queryFn: () => (fail ? throwError(() => error) : of('a')),
          retry: false,
        }))

        fail = true

        const refetched = settled(result.refetch())

        flushMicrotasks()

        // The data it had stays, next to the error.
        expect(refetched.error).toBeUndefined()
        expect(refetched.value).toEqual({ data: 'a', error })
      }))

      it('resolves with the data of a fetch that replaces it', fakeAsync(() => {
        const { queryFn, resolve, cancelled } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(result.refetch())

        // An invalidation replaces the request in flight with a new one.
        client.invalidateQueries({ queryKey: ['r'] })
        resolve('b')
        flushMicrotasks()

        expect(cancelled()).toBe(1)
        expect(refetched.value?.data).toBe('b')
      }))

      it('resolves when the component goes away before the response', fakeAsync(() => {
        const { queryFn } = requests<string>()
        const { fixture, result } = mount(() => ({ queryKey: ['r'], queryFn }))
        const refetched = settled(result.refetch())

        // The last component showing the query is gone, so its fetch is
        // cancelled before there's any data.
        fixture.destroy()
        flushMicrotasks()

        expect(refetched.error).toBeUndefined()
        expect(refetched.value).toEqual({ data: undefined, error: null })
      }))

      it('refetches a disabled query and resolves with its data', fakeAsync(() => {
        const { result } = mount(() => ({
          queryKey: ['r'],
          queryFn: () => of('a'),
          enabled: false,
        }))
        const refetched = settled(result.refetch())

        flushMicrotasks()

        expect(refetched.value?.data).toBe('a')
      }))

      it("doesn't surface a failure nobody waits for as an unhandled rejection", fakeAsync(() => {
        const { result } = mount(() => ({
          queryKey: ['r'],
          queryFn: () => throwError(() => new Error('down')),
          retry: false,
        }))

        result.refetch()

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).not.toThrow()
        expect(result.isError()).toBe(true)
      }))

      it('rejects with the error of a refetch that fails, with throwOnError', fakeAsync(() => {
        const error = new Error('down')
        let fail = false
        const { result } = mount(() => ({
          queryKey: ['r'],
          queryFn: () => (fail ? throwError(() => error) : of('a')),
          retry: false,
        }))

        fail = true

        const refetched = settled(result.refetch({ throwOnError: true }))

        flushMicrotasks()

        expect(refetched.error).toBe(error)
        // The query shows the failure as it does without the option.
        expect(result.error()).toBe(error)
        expect(result.data()).toBe('a')
      }))

      it('rejects with a CancelledError once cancelQueries() stops the first load it waits for, with throwOnError', fakeAsync(() => {
        const { queryFn } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))
        const refetched = settled(result.refetch({ throwOnError: true }))

        client.cancelQueries({ queryKey: ['r'] })
        flushMicrotasks()

        expect(refetched.error).toBeInstanceOf(CancelledError)
      }))

      it('resolves with the data once cancelQueries() stops a refetch of a query that holds some, with throwOnError', fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(result.refetch({ throwOnError: true }))

        client.cancelQueries({ queryKey: ['r'] })
        flushMicrotasks()

        expect(refetched.value).toEqual({ data: 'a', error: null })
      }))

      it('rejects with a CancelledError once removeQueries() removes the query, data and all, with throwOnError', fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(result.refetch({ throwOnError: true }))

        client.removeQueries({ queryKey: ['r'] })
        flushMicrotasks()

        expect(refetched.error).toBeInstanceOf(CancelledError)
      }))

      it('resolves once the refetch lands, with throwOnError too', fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(result.refetch({ throwOnError: true }))

        resolve('b')
        flushMicrotasks()

        expect(refetched.value).toEqual({ data: 'b', error: null })
      }))

      // An app may pass refetch on as a callback: catch() then hands it the
      // reason in place of options, and that may be null.
      it('refetches as usual when passed on as a callback that gets null', fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({ queryKey: ['r'], queryFn }))

        resolve('a')

        const refetched = settled(Promise.reject(null).catch(result.refetch))

        flushMicrotasks()
        resolve('b')
        flushMicrotasks()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(refetched.value).toEqual({ data: 'b', error: null })
      }))

      it('surfaces a failure nobody catches as an unhandled rejection, with throwOnError', fakeAsync(() => {
        const { result } = mount(() => ({
          queryKey: ['r'],
          queryFn: () => throwError(() => new Error('down')),
          retry: false,
        }))

        flushMicrotasks()
        result.refetch({ throwOnError: true })

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).toThrowError(/down/)
      }))
    })
  })

  // One invalidateQueries() call costs one request per query, however many
  // components observe it. The scenarios resolve the refetch and run change
  // detection again: some of what can go wrong only happens once it lands.
  describe('invalidation', () => {
    it('makes one request for all observers of a key', () => {
      const { queryFn, inFlight, cancelled, resolve } = requests<string>()
      const { fixture, results } = mountMany(
        3,
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          // Fresh until invalidated, so only the invalidation can fetch.
          staleTime: Infinity,
        }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      // One on mount, one for the invalidation.
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(inFlight()).toBe(1)
      expect(cancelled()).toBe(0)

      resolve('v2')
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(results.map((result) => result.data())).toEqual(['v2', 'v2', 'v2'])
    })

    it('makes one request per invalidation at the default staleTime', () => {
      const { queryFn, inFlight, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      resolve('v2')
      fixture.detectChanges()

      // staleTime 0 makes the refetched data stale at once: anything that
      // wakes the fetch now, such as the invalidated flag clearing, would
      // send another request.
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(inFlight()).toBe(0)
      expect(result.data()).toBe('v2')
    })

    it('makes one request for all observers at the default staleTime', () => {
      const { queryFn, inFlight, cancelled, resolve } = requests<string>()
      const { fixture, results } = mountMany(
        3,
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      resolve('v2')
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(cancelled()).toBe(0)
      expect(inFlight()).toBe(0)
      expect(results.map((result) => result.data())).toEqual(['v2', 'v2', 'v2'])
    })

    it('makes one request when queryFn is synchronous', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v'))
      const { fixture } = mountMany(
        3,
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )
      // Each host fetches on mount: the request resolves at once, so at
      // staleTime 0 the next host finds stale data rather than a request to
      // share. Only what the invalidation adds is under test.
      const mounted = queryFn.calls.count()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(queryFn.calls.count() - mounted).toBe(1)
    })

    it('restarts the refetch when invalidated again while it runs', () => {
      const { queryFn, inFlight, cancelled, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      // A second write lands while the first refetch is in flight. That
      // refetch may have read the data before the write, so it must not be
      // the one that clears the invalidation.
      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(cancelled()).toBe(1)
      expect(inFlight()).toBe(1)

      resolve('v3')
      fixture.detectChanges()

      expect(result.data()).toBe('v3')
    })

    it('refetches again when invalidated as the refetch resolves', () => {
      const { queryFn, inFlight, resolve } = requests<string>()
      const { fixture } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      // The response and the next invalidation both arrive before change
      // detection runs again.
      resolve('v2')
      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(inFlight()).toBe(1)
    })

    it("retries a refetch that fails as the component's retry says", fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))

      resolve('v1')
      client.invalidateQueries({ queryKey: ['todos'] })
      fail(new Error('blip'))
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(3)

      resolve('v2')

      expect(result.data()).toBe('v2')
      expect(result.error()).toBeNull()
    }))

    it('does not refetch for a disabled observer until it is enabled', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.setQueryData(['todo', 1], 'cached')

      @Component({ selector: 'app-host', template: '' })
      class Host {
        readonly id = input.required<number>()

        readonly result = injectQuery(() => ({
          queryKey: ['todo', this.id()],
          queryFn,
          staleTime: Infinity,
          enabled: this.enabled(),
        }))

        // Declared after the query on purpose: it doesn't exist yet while the
        // query is being created.
        readonly enabled = signal(false)
      }

      @Component({ imports: [Host], template: '<app-host [id]="1" />' })
      class Parent {
        readonly host = viewChild.required(Host)
      }

      const fixture = TestBed.createComponent(Parent)

      fixture.detectChanges()

      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(queryFn).not.toHaveBeenCalled()

      fixture.componentInstance.host().enabled.set(true)
      fixture.detectChanges()

      // The cached data is fresh for staleTime: Infinity, so only the pending
      // invalidation can make it fetch now.
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(fixture.componentInstance.host().result.data()).toBe('fresh')
    })

    it('refetches an invalidated query once a component uses it', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.setQueryData(['todo', 1], 'cached')
      client.invalidateQueries({ queryKey: ['todo', 1] })

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      // Fresh for staleTime: Infinity, so only the invalidation makes it
      // fetch on mount.
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    })

    it('clears the stale mark once the refetch it caused lands', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })

      client.setQueryData(['todo', 1], 'cached')
      client.invalidateQueries({ queryKey: ['todo', 1] })
      mount(options, 1).fixture.destroy()

      // Fresh for staleTime: Infinity, and no longer marked: nothing to fetch.
      const { result } = mount(options, 1)

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    })

    it('keeps the stale mark when the refetch it caused is stopped', () => {
      const { queryFn, cancelled } = requests<string>()
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })

      client.setQueryData(['todo', 1], 'cached')
      client.invalidateQueries({ queryKey: ['todo', 1] })
      // Leaving before the response stops the request.
      mount(options, 1).fixture.destroy()

      expect(cancelled()).toBe(1)

      // Still marked, so it's fetched again, fresh as staleTime says it is.
      mount(options, 1)

      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    // A fetch already in flight when the query is invalidated may have read
    // the data before the change: when nothing replaces it, its response
    // mustn't clear the stale mark. One that started after the invalidation
    // read the data after it, and clears the mark as usual.
    it('keeps the stale mark when a prefetch from before the invalidation lands', () => {
      const prefetch = requests<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      // Nobody shows the key yet, so the invalidation only marks it.
      client.fetchQuery(['todo', 1], prefetch.queryFn)
      client.invalidateQueries({ queryKey: ['todo', 1] })
      prefetch.resolve('read before the change')

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      // Fresh for staleTime: Infinity, so only the stale mark makes it fetch.
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    })

    it('keeps the stale mark when a fetchQuery waits for the prefetch from before the invalidation', fakeAsync(() => {
      const prefetch = requests<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.fetchQuery(['todo', 1], prefetch.queryFn)
      client.invalidateQueries({ queryKey: ['todo', 1] })

      // A key already fetching is waited for, not fetched again.
      const waited = settled(
        client.fetchQuery(['todo', 1], () => of('not asked')),
      )

      prefetch.resolve('read before the change')
      flushMicrotasks()

      expect(waited).toEqual({ value: 'read before the change' })

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      // Fresh for staleTime: Infinity, so only the stale mark makes it fetch.
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    }))

    it('keeps the stale mark when a first load outlives its component and lands after the invalidation', fakeAsync(() => {
      const firstLoad = deferred<string>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValues(firstLoad.promise, Promise.resolve('fresh'))
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })

      // Leaving doesn't stop a promise: it lands after an invalidation that
      // only marked the key, as nobody showed it any more.
      mount(options, 1).fixture.destroy()
      client.invalidateQueries({ queryKey: ['todo', 1] })
      firstLoad.resolve('read before the change')
      flushMicrotasks()

      const { result } = mount(options, 1)

      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('fresh')
    }))

    it("keeps the stale mark when refetchType 'none' comes during a refetch", () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('cached')
      result.refetch()
      client.invalidateQueries({ queryKey: ['todo', 1], refetchType: 'none' })
      resolve('read before the change')

      // Back on the tab: still marked, so it refetches, although the data is
      // fresh for staleTime: Infinity.
      leaveAndComeBack()
      resolve('fresh')

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(result.data()).toBe('fresh')
    })

    it("keeps the stale mark when refetchType 'none' comes during a first load", () => {
      const { queryFn, resolve } = requests<string>()
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })

      mount(options, 1)
      client.invalidateQueries({ queryKey: ['todo', 1], refetchType: 'none' })
      resolve('read before the change')

      // Another component starts showing the key: still marked, so it
      // refetches.
      const { result } = mount(options, 1)

      resolve('fresh')

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('fresh')
    })

    it('keeps the stale mark when invalidated again during the fetch the mark started', () => {
      const prefetch = requests<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.setQueryData(['todo', 1], 'cached')
      client.invalidateQueries({ queryKey: ['todo', 1] })
      // Only the mark makes this fetch; the query stays marked while it runs.
      client.fetchQuery(['todo', 1], prefetch.queryFn, { staleTime: Infinity })
      client.invalidateQueries({ queryKey: ['todo', 1] })
      prefetch.resolve('read before the second change')

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    })

    it('clears the stale mark once a retry started after the invalidation lands', fakeAsync(() => {
      const prefetch = requests<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.fetchQuery(['todo', 1], prefetch.queryFn, {
        retry: 1,
        retryDelay: 100,
      })
      prefetch.fail(new Error('down'))
      // Between the attempts: the retry reads the data after the change.
      client.invalidateQueries({ queryKey: ['todo', 1] })
      tick(100)
      prefetch.resolve('read after the change')

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      // Fresh for staleTime: Infinity, and no longer marked: nothing to fetch.
      expect(queryFn).not.toHaveBeenCalled()
      expect(result.data()).toBe('read after the change')
    }))

    it('keeps the stale mark when invalidated while a retry runs', fakeAsync(() => {
      const prefetch = requests<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))

      client.fetchQuery(['todo', 1], prefetch.queryFn, {
        retry: 1,
        retryDelay: 100,
      })
      prefetch.fail(new Error('down'))
      tick(100)
      // The retry's request is running: it may have read the data before the
      // change.
      client.invalidateQueries({ queryKey: ['todo', 1] })
      prefetch.resolve('read before the change')

      const { result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fresh')
    }))

    it('clears the stale mark once the refetch that replaced a running one lands', () => {
      const { queryFn, resolve, cancelled } = requests<string>()
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })
      const { result } = mount(options, 1)

      resolve('cached')
      result.refetch()
      // A component shows the key, so the invalidation replaces the refetch
      // in flight with one that reads the data after the change.
      client.invalidateQueries({ queryKey: ['todo', 1] })
      resolve('fresh')

      expect(cancelled()).toBe(1)

      // Fresh for staleTime: Infinity, and no longer marked: nothing to fetch.
      mount(options, 1)

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(result.data()).toBe('fresh')
    })

    it('leaves the previous key alone when invalidated before the key switch', () => {
      // The key reads a plain signal, not an input: an input only changes
      // with change detection, and this has to happen before it.
      const id = signal(1)
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(`v${id()}`))
      const { fixture } = mount(() => ({
        queryKey: ['item', id()],
        queryFn,
        staleTime: Infinity,
      }))

      // The key has moved on, but change detection hasn't switched the
      // observer to it yet: queryFn now fetches item 2.
      id.set(2)
      client.invalidateQueries({ queryKey: ['item', 1] })

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['item', 1])).toBe('v1')

      fixture.detectChanges()

      expect(client.getQueryData(['item', 1])).toBe('v1')
    })

    it('does not make an effect that invalidates track what queryFn reads', () => {
      const dep = signal(1)
      const queryFn = jasmine.createSpy('queryFn').and.callFake(() => of(dep()))
      let runs = 0

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery(() => ({
          queryKey: ['dep'],
          queryFn,
          staleTime: Infinity,
        }))

        constructor() {
          // Stopped after 20 runs, so a loop fails the expectations rather
          // than hanging the test.
          effect(() => {
            runs++

            if (runs > 20) return

            client.invalidateQueries({ queryKey: ['dep'] })
          })
        }
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()

      // One on mount, one for the effect's invalidation.
      expect(queryFn).toHaveBeenCalledTimes(2)

      dep.set(2)
      fixture.detectChanges()

      expect(runs).toBe(1)
    })

    // invalidateQueries() resolves once the matching queries on screen have
    // their refetches back. Settled with no value is `{ value: undefined }`,
    // pending is `{}`.
    describe('invalidateQueries() promise', () => {
      it('resolves once every query on screen has its refetch back', fakeAsync(() => {
        const list = requests<string>()
        const count = requests<number>()

        mount(() => ({ queryKey: ['todos'], queryFn: list.queryFn }))
        mount(() => ({ queryKey: ['todos', 'count'], queryFn: count.queryFn }))
        list.resolve('a')
        count.resolve(1)

        const invalidated = settled(
          client.invalidateQueries({ queryKey: ['todos'] }),
        )

        list.resolve('b')
        flushMicrotasks()
        expect(invalidated).toEqual({})

        count.resolve(2)
        flushMicrotasks()
        expect(invalidated).toEqual({ value: undefined })
      }))

      it('resolves at once when no query on screen matches', fakeAsync(() => {
        const other = requests<string>()

        // On screen, still loading, under another key.
        mount(() => ({ queryKey: ['other'], queryFn: other.queryFn }))
        client.setQueryData(['todos'], 'cached')

        const invalidated = settled(
          client.invalidateQueries({ queryKey: ['todos'] }),
        )

        flushMicrotasks()

        expect(invalidated).toEqual({ value: undefined })
      }))

      it("doesn't reject when a refetch fails", fakeAsync(() => {
        const error = new Error('down')
        let fail = false
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => (fail ? throwError(() => error) : of('a')),
          retry: false,
        }))

        fail = true

        const invalidated = settled(
          client.invalidateQueries({ queryKey: ['todos'] }),
        )

        flushMicrotasks()

        // The failure shows in the query, not in the promise.
        expect(invalidated).toEqual({ value: undefined })
        expect(result.error()).toBe(error)
      }))

      it('waits for the other refetches when one fails', fakeAsync(() => {
        const count = requests<number>()
        let fail = false

        mount(() => ({
          queryKey: ['todos'],
          queryFn: () => (fail ? throwError(() => new Error('down')) : of('a')),
          retry: false,
        }))
        mount(() => ({ queryKey: ['todos', 'count'], queryFn: count.queryFn }))
        count.resolve(1)
        fail = true

        const invalidated = settled(
          client.invalidateQueries({ queryKey: ['todos'] }),
        )

        flushMicrotasks()
        expect(invalidated).toEqual({})

        count.resolve(2)
        flushMicrotasks()
        expect(invalidated).toEqual({ value: undefined })
      }))

      it('waits for the refetch that replaces its own', fakeAsync(() => {
        const { queryFn, resolve, cancelled } = requests<string>()

        mount(() => ({ queryKey: ['todos'], queryFn }))
        resolve('a')

        const first = settled(client.invalidateQueries({ queryKey: ['todos'] }))
        // A second invalidation replaces the first one's refetch.
        const second = settled(
          client.invalidateQueries({ queryKey: ['todos'] }),
        )

        flushMicrotasks()
        expect(first).toEqual({})

        resolve('b')
        flushMicrotasks()

        expect(cancelled()).toBe(1)
        expect(first).toEqual({ value: undefined })
        expect(second).toEqual({ value: undefined })
      }))

      it("only marks the queries with refetchType: 'none'", fakeAsync(() => {
        const { queryFn, resolve } = requests<string>()

        mount(() => ({ queryKey: ['todos'], queryFn, staleTime: Infinity }))
        resolve('a')

        const invalidated = settled(
          client.invalidateQueries({
            queryKey: ['todos'],
            refetchType: 'none',
          }),
        )

        flushMicrotasks()

        expect(invalidated).toEqual({ value: undefined })
        expect(queryFn).toHaveBeenCalledTimes(1)

        // Marked stale, so the next component to show it refetches it,
        // although its staleTime would keep the data fresh.
        mount(() => ({ queryKey: ['todos'], queryFn, staleTime: Infinity }))

        expect(queryFn).toHaveBeenCalledTimes(2)
      }))

      it("doesn't surface a failed refetch nobody waits for as an unhandled rejection", fakeAsync(() => {
        let fail = false

        mount(() => ({
          queryKey: ['todos'],
          queryFn: () => (fail ? throwError(() => new Error('down')) : of('a')),
          retry: false,
        }))
        fail = true
        client.invalidateQueries({ queryKey: ['todos'] })

        // fakeAsync rethrows an unhandled rejection when microtasks run.
        expect(() => flushMicrotasks()).not.toThrow()
      }))
    })
  })

  // refetchQueries() refetches the matching queries on screen, fresh or not,
  // unless a component shows their data as 'static' (see the staleTime
  // specs), and leaves the rest as they are.
  describe('refetchQueries', () => {
    it('refetches a query on screen once, fresh as its data is', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { results } = mountMany(2, () => ({
        queryKey: ['todos'],
        queryFn,
        staleTime: Infinity,
      }))

      resolve('a')

      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      // Two components show it, one request.
      expect(queryFn).toHaveBeenCalledTimes(2)

      flushMicrotasks()
      expect(refetched).toEqual({})

      resolve('b')
      flushMicrotasks()

      expect(refetched).toEqual({ value: undefined })
      expect(results[0].data()).toBe('b')
    }))

    it('refetches only the queries the filter matches', fakeAsync(() => {
      const todos = jasmine.createSpy('todos').and.returnValue(of('a'))
      const user = jasmine.createSpy('user').and.returnValue(of('Ann'))

      mount(() => ({
        queryKey: ['todos'],
        queryFn: todos,
        staleTime: Infinity,
      }))
      mount(() => ({ queryKey: ['user'], queryFn: user, staleTime: Infinity }))
      client.refetchQueries({ queryKey: ['todos'] })

      expect(todos).toHaveBeenCalledTimes(2)
      expect(user).toHaveBeenCalledTimes(1)
    }))

    it('leaves a query nobody shows alone, not even marked stale', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('a'))

      client.setQueryData(['todos'], 'cached')

      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      flushMicrotasks()

      expect(refetched).toEqual({ value: undefined })

      // Its data is still fresh for a component that keeps data fresh for
      // long, so showing it fetches nothing.
      mount(() => ({ queryKey: ['todos'], queryFn, staleTime: Infinity }))

      expect(queryFn).not.toHaveBeenCalled()
    }))

    it('skips a query whose components are all disabled', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('a'))

      mount(() => ({ queryKey: ['todos'], queryFn, enabled: false }))

      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      flushMicrotasks()

      expect(refetched).toEqual({ value: undefined })
      expect(queryFn).not.toHaveBeenCalled()
    }))

    it('replaces a fetch in flight while the query has data', fakeAsync(() => {
      const { queryFn, resolve, cancelled } = requests<string>()

      client.setQueryData(['todos'], 'a')
      // A refetch of the cached data is in flight.
      mount(() => ({ queryKey: ['todos'], queryFn }))

      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      resolve('b')
      flushMicrotasks()

      expect(cancelled()).toBe(1)
      expect(refetched).toEqual({ value: undefined })
    }))

    it("doesn't reject when a refetch fails", fakeAsync(() => {
      const error = new Error('down')
      let fail = false
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn: () => (fail ? throwError(() => error) : of('a')),
        retry: false,
      }))

      fail = true

      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      flushMicrotasks()

      // The failure shows in the query, not in the promise.
      expect(refetched).toEqual({ value: undefined })
      expect(result.error()).toBe(error)
    }))
  })

  // resetQueries() puts the matching queries back to how a new one starts, and
  // loads the ones on screen again. What a component showed before is gone at
  // once, rather than when the new data lands.
  describe('resetQueries', () => {
    it('shows the loading state at once, and loads the query once for all its components', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, results } = mountMany(2, () => ({
        queryKey: ['cart'],
        queryFn,
        staleTime: Infinity,
      }))

      resolve('old cart')

      const reset = settled(client.resetQueries({ queryKey: ['cart'] }))

      expect(results.map((cart) => cart.data())).toEqual([undefined, undefined])
      expect(results.map((cart) => cart.isLoading())).toEqual([true, true])

      fixture.detectChanges()
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(reset).toEqual({})

      resolve('new cart')
      fixture.detectChanges()
      flushMicrotasks()

      expect(results.map((cart) => cart.data())).toEqual([
        'new cart',
        'new cart',
      ])
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(reset).toEqual({ value: undefined })
    }))

    // In a disabled component: no new fetch takes them away there, only the
    // reset does. Stopping the fetch in flight mustn't bring them back.
    it('takes the error and the failure counts away too', () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['report'],
        queryFn,
        enabled: false,
        retry: false,
      }))

      result.refetch()
      fail(new Error('down'))
      result.refetch()
      client.resetQueries({ queryKey: ['report'] })

      expect(result.status()).toBe('pending')
      expect(result.error()).toBeNull()
      expect(result.errorUpdateCount()).toBe(0)
      expect(result.errorUpdatedAt()).toBe(0)
      expect(result.failureCount()).toBe(0)
      expect(result.failureReason()).toBeNull()
    })

    it("leaves a query nobody shows without data, so it loads like a new one once it's shown", () => {
      const { queryFn } = requests<string>()

      cache(['cart'])
      client.resetQueries({ queryKey: ['cart'] })

      // With these options a component doesn't refetch data the cache holds.
      const { result } = mount(() => ({
        queryKey: ['cart'],
        queryFn,
        staleTime: Infinity,
        refetchOnMount: false,
      }))

      expect(result.isLoading()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it("takes the data from a disabled component, and doesn't fetch for it", fakeAsync(() => {
      const queryFn = answers()

      cache(['report'])

      const { fixture, result } = mount(() => ({
        queryKey: ['report'],
        queryFn,
        enabled: false,
      }))
      const reset = settled(client.resetQueries({ queryKey: ['report'] }))

      fixture.detectChanges()
      flushMicrotasks()

      expect(result.data()).toBeUndefined()
      expect(result.status()).toBe('pending')
      expect(result.isFetching()).toBe(false)
      expect(queryFn).not.toHaveBeenCalled()
      expect(reset).toEqual({ value: undefined })
    }))

    // The header stays on screen when the user signs out: one handler changes
    // the user and resets the queries, before change detection runs.
    it('fetches nothing for a component whose enabled has just turned off, such as on a sign-out', () => {
      const userId = signal<number | null>(1)
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['profile'],
        queryFn,
        enabled: userId() !== null,
      }))

      resolve('Ann')
      userId.set(null)
      client.resetQueries()
      fixture.detectChanges()

      expect(result.data()).toBeUndefined()
      expect(queryFn).toHaveBeenCalledTimes(1)

      userId.set(2)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('stops a fetch in flight, and gives whoever waited for it what the new one brings', fakeAsync(() => {
      const { queryFn, resolve, cancelled } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['cart'], queryFn }))
      // One waits for the first load, the other for the refetch after it.
      const joined = settled(client.query({ queryKey: ['cart'], queryFn }))
      const refetched = settled(result.refetch())
      const reset = settled(client.resetQueries({ queryKey: ['cart'] }))

      flushMicrotasks()

      expect(cancelled()).toBe(1)
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(joined).toEqual({})
      expect(refetched).toEqual({})
      expect(reset).toEqual({})

      resolve('new cart')
      flushMicrotasks()

      expect(joined).toEqual({ value: 'new cart' })
      expect(refetched).toEqual({ value: { data: 'new cart', error: null } })
      expect(reset).toEqual({ value: undefined })
      // No third request: the new fetch is the refetch asked for, too.
      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it("doesn't reject when the new fetch fails", fakeAsync(() => {
      const error = new Error('down')
      let fail = false
      const { result } = mount(() => ({
        queryKey: ['cart'],
        queryFn: () => (fail ? throwError(() => error) : of('old cart')),
        retry: false,
      }))

      fail = true

      const reset = settled(client.resetQueries({ queryKey: ['cart'] }))

      flushMicrotasks()

      // The failure shows in the query, not in the promise.
      expect(reset).toEqual({ value: undefined })
      expect(result.error()).toBe(error)
      expect(result.data()).toBeUndefined()
    }))

    it("loads data shown as 'static' again, since none is left to keep", () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['countries'],
        queryFn,
        staleTime: 'static',
      }))

      resolve('old countries')
      client.resetQueries({ queryKey: ['countries'] })

      expect(result.isLoading()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('leaves the query without data when cancelQueries() stops the new fetch', () => {
      const { queryFn, resolve, inFlight } = requests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['cart'],
        queryFn,
      }))

      resolve('old cart')
      client.resetQueries({ queryKey: ['cart'] })
      client.cancelQueries({ queryKey: ['cart'] })
      fixture.detectChanges()

      expect(result.data()).toBeUndefined()
      expect(result.status()).toBe('pending')
      expect(inFlight()).toBe(0)
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('turns isFetched() and isFetchedAfterMount() false until the new data lands', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['cart'], queryFn }))

      resolve('old cart')
      client.resetQueries({ queryKey: ['cart'] })

      expect(result.isFetched()).toBe(false)
      expect(result.isFetchedAfterMount()).toBe(false)

      resolve('new cart')

      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    describe('with initialData', () => {
      it('starts from it again, asking a function anew, and fetches', fakeAsync(() => {
        let draft = 'empty cart'
        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['cart'],
          queryFn,
          initialData: () => draft,
        }))

        resolve('old cart')
        draft = 'draft cart'
        tick(1000)
        client.resetQueries({ queryKey: ['cart'] })

        expect(result.data()).toBe('draft cart')
        expect(result.dataUpdatedAt()).toBe(Date.now())
        expect(result.isFetching()).toBe(true)
        expect(result.isFetched()).toBe(false)
        expect(queryFn).toHaveBeenCalledTimes(2)
      }))

      it('starts from it again in a disabled component too, as old as initialDataUpdatedAt says', () => {
        cache(['report'])

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['report'],
          queryFn,
          enabled: false,
          initialData: 'draft report',
          initialDataUpdatedAt: 1000,
        }))

        client.resetQueries({ queryKey: ['report'] })

        expect(result.data()).toBe('draft report')
        expect(result.dataUpdatedAt()).toBe(1000)
        expect(queryFn).not.toHaveBeenCalled()
      })

      it('takes it from whichever component has one', () => {
        cache(['report'])

        const { result } = mount(() => ({
          queryKey: ['report'],
          queryFn: () => new Subject<string>(),
        }))

        mount(() => ({
          queryKey: ['report'],
          queryFn: () => new Subject<string>(),
          initialData: 'draft report',
        }))
        client.resetQueries({ queryKey: ['report'] })

        expect(result.data()).toBe('draft report')
      })

      // One handler picks the next todo and resets the queries, before change
      // detection moves the component to it.
      it("doesn't put the initialData of the next key under the key before", () => {
        const id = signal(1)

        cache(['todo', 1])
        mount(() => ({
          queryKey: ['todo', id()],
          queryFn: () => new Subject<string>(),
          initialData: `draft ${id()}`,
        }))
        id.set(2)
        client.resetQueries()

        expect(client.getQueryData(['todo', 1])).toBeUndefined()
      })

      it("stays at it when the component shows it as 'static'", () => {
        cache(['countries'])

        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['countries'],
          queryFn,
          staleTime: 'static',
          initialData: 'built-in countries',
        }))

        client.resetQueries({ queryKey: ['countries'] })
        fixture.detectChanges()

        expect(result.data()).toBe('built-in countries')
        expect(queryFn).not.toHaveBeenCalled()
      })

      // A detail takes its row from the list, and the reset matches both. The
      // row from before the reset mustn't come back, whichever of the two the
      // cache has held longer.
      for (const first of ['list', 'detail'] as const) {
        it(`isn't taken from a list that is reset too (the ${first} cached first)`, () => {
          const old: Todo = { id: 1, title: 'Old title' }

          if (first === 'detail') {
            client.setQueryData(['todos', 'detail', 1], old)
          }

          client.setQueryData(['todos', 'list'], [old])
          client.setQueryData(['todos', 'detail', 1], old)

          const { queryFn } = requests<Todo>()
          const { result } = mount(() => ({
            queryKey: ['todos', 'detail', 1],
            queryFn,
            initialData: () =>
              client
                .getQueryData<Todo[]>(['todos', 'list'])
                ?.find((todo) => todo.id === 1),
          }))

          client.resetQueries({ queryKey: ['todos'] })

          expect(result.data()).toBeUndefined()
          expect(result.isLoading()).toBe(true)
        })
      }

      it("hands what its function throws to the app's ErrorHandler, and loads the query and the others", fakeAsync(() => {
        const handleError = spyOn(TestBed.inject(ErrorHandler), 'handleError')
        const error = new Error('broken draft')
        let broken = false
        const cart = requests<string>()
        const shipping = requests<string>()
        const cartHost = mount(() => ({
          queryKey: ['checkout', 'cart'],
          queryFn: cart.queryFn,
          initialData: () => {
            if (broken) throw error

            return 'draft cart'
          },
        }))
        const shippingHost = mount(() => ({
          queryKey: ['checkout', 'shipping'],
          queryFn: shipping.queryFn,
        }))

        cart.resolve('old cart')
        shipping.resolve('old quote')
        broken = true

        const reset = settled(client.resetQueries({ queryKey: ['checkout'] }))

        expect(handleError.calls.allArgs()).toEqual([[error]])
        expect(cartHost.result.isLoading()).toBe(true)
        expect(shippingHost.result.isLoading()).toBe(true)

        cart.resolve('new cart')
        shipping.resolve('new quote')
        flushMicrotasks()

        expect(reset).toEqual({ value: undefined })
        expect(cartHost.result.data()).toBe('new cart')
        expect(shippingHost.result.data()).toBe('new quote')
      }))
    })

    // A component remembers some of what it showed before, and none of it may
    // come back once its query is reset.
    describe('what a component showed before', () => {
      it("doesn't count for isFetchedAfterMount(), which turns true with the new data", () => {
        // Both components start on data that was fetched before them.
        cache(['cart'])

        const { queryFn, resolve } = requests<string>()
        const { results } = mountMany(2, () => ({
          queryKey: ['cart'],
          queryFn,
          staleTime: Infinity,
        }))
        const flags = (): boolean[] =>
          results.map((cart) => cart.isFetchedAfterMount())

        client.resetQueries({ queryKey: ['cart'] })

        expect(flags()).toEqual([false, false])

        resolve('new cart')

        expect(flags()).toEqual([true, true])
      })

      // One handler picks the next todo, fetches it and picks the first one
      // again, before change detection: the component never leaves the first.
      it("doesn't count for isFetchedAfterMount() after the key goes and comes back either", () => {
        const id = signal(1)

        cache(['todo', 1])

        const { fixture, result } = mount(() => ({
          queryKey: ['todo', id()],
          queryFn: answers(),
          staleTime: Infinity,
        }))

        client.resetQueries({ queryKey: ['todo', 1] })
        id.set(2)
        result.refetch()
        id.set(1)
        fixture.detectChanges()

        expect(result.data()).toBe('fresh')
        expect(result.isFetchedAfterMount()).toBe(true)
      })

      // The form reads the address while it's being created, before its effects
      // run, and the page around it resets the queries when it opens.
      it("doesn't count for isFetchedAfterMount() when it was read before the component's effects ran", () => {
        cache(['address'])

        @Component({ template: '' })
        class Form {
          readonly address = injectQuery(() => ({
            queryKey: ['address'],
            queryFn: answers(),
          }))

          readonly hint = this.address.data()
        }

        const fixture = TestBed.createComponent(Form)

        client.resetQueries({ queryKey: ['address'] })
        fixture.detectChanges()

        const { address } = fixture.componentInstance

        expect(address.data()).toBe('fresh')
        expect(address.isFetchedAfterMount()).toBe(true)
      })

      it("doesn't come back with keepPreviousData: not the page before, and not under the next one", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture, result, value } = mount(
          (page) => ({
            queryKey: ['orders', page()],
            queryFn,
            placeholderData: keepPreviousData,
          }),
          1,
        )

        resolve('orders 1')
        value.set(2)
        fixture.detectChanges()
        resolve('orders 2')
        client.resetQueries({ queryKey: ['orders'] })

        expect(result.data()).toBeUndefined()
        expect(result.isLoading()).toBe(true)

        value.set(3)
        fixture.detectChanges()

        expect(result.data()).toBeUndefined()
      })

      it('goes away with keepPreviousData while the next page is still loading', () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture, result, value } = mount(
          (page) => ({
            queryKey: ['orders', page()],
            queryFn,
            placeholderData: keepPreviousData,
          }),
          1,
        )

        resolve('orders 1')
        value.set(2)
        fixture.detectChanges()

        expect(result.data()).toBe('orders 1')

        client.resetQueries({ queryKey: ['orders'] })

        expect(result.data()).toBeUndefined()
        expect(result.isLoading()).toBe(true)
      })

      it('is gone by the time a subscriber of queryEvents hears of the reset', () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture, result, value } = mount(
          (page) => ({
            queryKey: ['orders', page()],
            queryFn,
            placeholderData: keepPreviousData,
          }),
          1,
        )

        resolve('orders 1')
        value.set(2)
        fixture.detectChanges()
        resolve('orders 2')

        const shown: unknown[] = []

        client.queryEvents.subscribe((event) => {
          if (event.type === 'updated' && event.action.type === 'reset') {
            shown.push(result.data())
          }
        })
        client.resetQueries({ queryKey: ['orders', 2] })

        expect(shown).toEqual([undefined])
      })

      it("doesn't come back from select, even when it throws for the placeholder", () => {
        client.setQueryData(['user'], { name: 'Ann' })

        const { result } = mount<
          { name: string | null },
          Error,
          number,
          string
        >(() => ({
          queryKey: ['user'],
          queryFn: () => new Subject<{ name: string | null }>(),
          enabled: false,
          placeholderData: { name: null },
          select: ({ name }) => {
            if (name === null) throw new Error('no name yet')

            return name
          },
        }))

        expect(result.data()).toBe('Ann')

        client.resetQueries({ queryKey: ['user'] })

        expect(result.error()).toEqual(new Error('no name yet'))
        expect(result.data()).toBeUndefined()
      })

      // One handler switches the account, resets the queries and reads the
      // name, before change detection moves the component to the new account.
      it("doesn't come back from select once the key has moved on", () => {
        const account = signal(1)

        client.setQueryData(['profile', 1], { name: 'Ann' })

        const { result } = mount<{ name: string }, Error, number, string>(
          () => ({
            queryKey: ['profile', account()],
            queryFn: () => new Subject<{ name: string }>(),
            select: ({ name }) => name,
          }),
        )

        expect(result.data()).toBe('Ann')

        account.set(2)
        client.resetQueries()

        expect(result.data()).toBeUndefined()
      })
    })

    describe('a query that depends on another one', () => {
      // The projects are first in the cache, so the reset reaches them while
      // the user they depend on is still there.
      it('waits for the other one, even when the cache has held the dependent one longer', fakeAsync(() => {
        const user = requests<{ id: number }>()
        const projects = answers()

        client.setQueryData(['projects', 7], 'cached')
        client.setQueryData(['user'], { id: 7 })

        @Component({ template: '' })
        class Host {
          readonly user = injectQuery(() => ({
            queryKey: ['user'],
            queryFn: user.queryFn,
            staleTime: Infinity,
          }))

          readonly projects = injectQuery(() => ({
            queryKey: ['projects', this.user.data()?.id],
            queryFn: projects,
            enabled: this.user.data() !== undefined,
            staleTime: Infinity,
          }))
        }

        const fixture = TestBed.createComponent(Host)

        fixture.detectChanges()

        const reset = settled(client.resetQueries())

        fixture.detectChanges()

        expect(projects).not.toHaveBeenCalled()

        user.resolve({ id: 7 })
        flushMicrotasks()

        // The promise of the reset waits for the user only.
        expect(reset).toEqual({ value: undefined })
        expect(projects).not.toHaveBeenCalled()

        fixture.detectChanges()

        expect(projects).toHaveBeenCalledTimes(1)
        expect(fixture.componentInstance.projects.data()).toBe('fresh')
      }))

      it('is fetched at once when the other one has its initialData back, even when the cache has held the dependent one longer', () => {
        const projects = answers()

        client.setQueryData(['projects', 7], 'cached')

        @Component({ template: '' })
        class Host {
          readonly user = injectQuery(() => ({
            queryKey: ['user'],
            queryFn: () => new Subject<{ id: number }>(),
            initialData: { id: 7 },
            staleTime: Infinity,
          }))

          readonly projects = injectQuery(() => ({
            queryKey: ['projects', this.user.data()?.id],
            queryFn: projects,
            enabled: this.user.data() !== undefined,
            staleTime: Infinity,
          }))
        }

        const fixture = TestBed.createComponent(Host)

        fixture.detectChanges()

        expect(projects).not.toHaveBeenCalled()

        client.resetQueries()

        expect(projects).toHaveBeenCalledTimes(1)
        expect(fixture.componentInstance.projects.data()).toBe('fresh')
      })

      // The user is there before the page shows, as a route resolver leaves
      // it, so the options of the projects read `data()!`. The reset takes the
      // user away, and they throw until it's back.
      it('loads again though its options throw until the other one is back', () => {
        const user = requests<{ id: number }>()
        const projects = answers()

        client.setQueryData(['user'], { id: 7 })

        @Component({ template: '' })
        class Host {
          readonly user = injectQuery(() => ({
            queryKey: ['user'],
            queryFn: user.queryFn,
            staleTime: Infinity,
          }))

          readonly projects = injectQuery(() => ({
            queryKey: ['projects', this.user.data()!.id],
            queryFn: projects,
            staleTime: Infinity,
          }))
        }

        const fixture = TestBed.createComponent(Host)

        fixture.detectChanges()
        client.resetQueries()

        expect(() => fixture.detectChanges()).toThrowError(TypeError)

        user.resolve({ id: 7 })
        fixture.detectChanges()

        expect(projects).toHaveBeenCalledTimes(2)
        expect(fixture.componentInstance.projects.data()).toBe('fresh')
      })

      // The projects ask the client for the user themselves, right after the
      // reset, and a component shows that user too.
      it('shares the fetch of the other one when its queryFn asks for that', fakeAsync(() => {
        let users = 0
        const user = {
          queryKey: ['user'],
          queryFn: () => {
            users++

            return Promise.resolve({ id: 7 })
          },
          staleTime: Infinity,
        }
        const projects = mount(() => ({
          queryKey: ['projects'],
          queryFn: async () => `projects of ${(await client.query(user)).id}`,
          staleTime: Infinity,
        }))

        flushMicrotasks()

        const profile = mount(() => user)

        client.resetQueries()
        flushMicrotasks()

        expect(projects.result.data()).toBe('projects of 7')
        expect(profile.result.data()).toEqual({ id: 7 })
        // Once before the reset, and once after it.
        expect(users).toBe(2)
      }))

      it('loads again though the other one is back before change detection', fakeAsync(() => {
        const projects = answers()

        @Component({ template: '' })
        class Host {
          readonly user = injectQuery(() => ({
            queryKey: ['user'],
            queryFn: () => Promise.resolve({ id: 7 }),
            staleTime: Infinity,
          }))

          readonly projects = injectQuery(() => ({
            queryKey: ['projects', this.user.data()?.id],
            queryFn: projects,
            enabled: this.user.data() !== undefined,
            staleTime: Infinity,
          }))
        }

        const fixture = TestBed.createComponent(Host)

        fixture.detectChanges()
        flushMicrotasks()
        fixture.detectChanges()
        client.resetQueries()
        flushMicrotasks()
        fixture.detectChanges()

        expect(projects).toHaveBeenCalledTimes(2)
        expect(fixture.componentInstance.projects.data()).toBe('fresh')
      }))

      // Nothing is fetched after the first reset, since the data written then
      // is fresh.
      it('loads again after a second reset when the first one fetched nothing', fakeAsync(() => {
        const projects = answers()

        client.setQueryData(['user'], { id: 7 })

        @Component({ template: '' })
        class Host {
          readonly user = injectQuery(() => ({
            queryKey: ['user'],
            queryFn: () => Promise.resolve({ id: 7 }),
            staleTime: Infinity,
          }))

          readonly projects = injectQuery(() => ({
            queryKey: ['projects'],
            queryFn: projects,
            enabled: this.user.data() !== undefined,
            staleTime: Infinity,
          }))
        }

        const fixture = TestBed.createComponent(Host)

        fixture.detectChanges()
        client.resetQueries()
        client.setQueryData(['projects'], 'written')
        flushMicrotasks()
        fixture.detectChanges()

        expect(projects).toHaveBeenCalledTimes(1)

        client.resetQueries()
        flushMicrotasks()
        fixture.detectChanges()

        expect(projects).toHaveBeenCalledTimes(2)
      }))
    })
  })

  // A query that failed before it had any data reads like a first load while
  // it's tried again: 'pending', loading, no error. One that has data keeps
  // it, and its error, while it refetches.
  describe('after a failed fetch', () => {
    it("goes back to 'pending' with no error while refetch() tries again", () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      fail(new Error('first'))
      result.refetch()

      expect(result.status()).toBe('pending')
      expect(result.isLoading()).toBe(true)
      expect(result.isError()).toBe(false)
      expect(result.error()).toBeNull()
      expect(result.isFetching()).toBe(true)

      const second = new Error('second')

      fail(second)

      expect(result.status()).toBe('error')
      expect(result.error()).toBe(second)
    })

    it('starts the new fetch with failureCount and failureReason cleared', () => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      fail(new Error('first'))

      expect(result.failureCount()).toBe(1)

      result.refetch()

      // The new fetch hasn't failed yet.
      expect(result.failureCount()).toBe(0)
      expect(result.failureReason()).toBeNull()

      resolve('todos')

      expect(result.data()).toBe('todos')
    })

    it('starts a refetch of cached data with failureCount and failureReason cleared', () => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      resolve('todos')
      result.refetch()
      fail(new Error('down'))

      expect(result.failureCount()).toBe(1)

      result.refetch()

      // The new fetch hasn't failed yet, though the data stays on screen.
      expect(result.data()).toBe('todos')
      expect(result.failureCount()).toBe(0)
      expect(result.failureReason()).toBeNull()
    })

    it('reads as loading in every component while invalidateQueries() refetches it', () => {
      const { queryFn, fail, resolve } = requests<string>()
      const { results } = mountMany(
        2,
        (id) => ({ queryKey: ['todo', id()], queryFn, retry: false }),
        1,
      )

      fail(new Error('down'))
      client.invalidateQueries({ queryKey: ['todo'] })

      // One request for both components.
      expect(queryFn).toHaveBeenCalledTimes(2)

      for (const result of results) {
        expect(result.isLoading()).toBe(true)
        expect(result.error()).toBeNull()
      }

      resolve('a')

      for (const result of results) {
        expect(result.data()).toBe('a')
      }
    })

    it('renders as loading, not with the old error, in a component that starts showing it', () => {
      const { queryFn, fail } = requests<string>()

      @Component({
        selector: 'app-todo',
        template: `
          @if (todo.isLoading()) {
            Loading…
          } @else if (todo.isError()) {
            Failed: {{ todo.error()?.message }}
          } @else {
            {{ todo.data() }}
          }
        `,
      })
      class TodoView {
        readonly id = input.required<number>()
        readonly todo = injectQuery(() => ({
          queryKey: ['todo', this.id()],
          queryFn,
          retry: false,
        }))
      }

      @Component({
        imports: [TodoView],
        template: '@if (shown()) { <app-todo [id]="1" /> }',
      })
      class Page {
        readonly shown = signal(true)
      }

      const fixture = TestBed.createComponent(Page)
      const text = (): string => fixture.nativeElement.textContent.trim()

      fixture.detectChanges()
      fail(new Error('down'))
      fixture.detectChanges()

      expect(text()).toBe('Failed: down')

      // The user leaves the page and comes back to it.
      fixture.componentInstance.shown.set(false)
      fixture.detectChanges()
      fixture.componentInstance.shown.set(true)
      fixture.detectChanges()

      // The first render already shows the new attempt.
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(text()).toBe('Loading…')
    })

    it('reads as loading while coming back to the tab refetches it', () => {
      const { queryFn, fail } = requests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))
      leaveAndComeBack()
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.isLoading()).toBe(true)
      expect(result.error()).toBeNull()
    })

    it('shows placeholderData while it is tried again', () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
        placeholderData: 'placeholder',
      }))

      fail(new Error('down'))
      result.refetch()

      expect(result.data()).toBe('placeholder')
      expect(result.isPlaceholderData()).toBe(true)
      expect(result.status()).toBe('success')
    })

    it("keeps its data, 'error' and the error while it refetches, if it has data", () => {
      const { queryFn, resolve, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))
      const error = new Error('down')

      resolve('a')
      result.refetch()
      fail(error)
      result.refetch()

      expect(result.status()).toBe('error')
      expect(result.data()).toBe('a')
      expect(result.error()).toBe(error)
      expect(result.isLoading()).toBe(false)
      expect(result.isFetching()).toBe(true)

      resolve('b')

      expect(result.status()).toBe('success')
      expect(result.data()).toBe('b')
      expect(result.error()).toBeNull()
    })

    // A new attempt stopped with nothing in its place leaves the query as it
    // was before the attempt, apart from what was written into it meanwhile.
    describe('when the new attempt is stopped', () => {
      it('shows the error again, with its failure count, after cancelQueries()', fakeAsync(() => {
        const { queryFn, fail } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
        }))
        const error = new Error('down')

        fail(error)

        const refetched = settled(result.refetch())

        client.cancelQueries({ queryKey: ['todos'] })
        flushMicrotasks()

        expect(result.status()).toBe('error')
        expect(result.error()).toBe(error)
        expect(result.failureCount()).toBe(1)
        expect(result.failureReason()).toBe(error)
        expect(result.isFetching()).toBe(false)
        expect(refetched.value).toEqual({ data: undefined, error })
      }))

      it('keeps what setQueryData() wrote meanwhile after cancelQueries()', () => {
        const { queryFn, fail } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
        }))

        fail(new Error('down'))
        result.refetch()
        client.setQueryData(['todos'], 'written')
        client.cancelQueries({ queryKey: ['todos'] })

        expect(result.status()).toBe('success')
        expect(result.data()).toBe('written')
        expect(result.error()).toBeNull()
      })

      it('keeps showing the error it had once removeQueries() drops it', () => {
        const { queryFn, fail } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
        }))
        const error = new Error('down')

        fail(error)
        result.refetch()
        client.removeQueries({ queryKey: ['todos'] })

        expect(result.status()).toBe('error')
        expect(result.error()).toBe(error)
        expect(result.failureCount()).toBe(1)
        expect(result.isFetching()).toBe(false)
      })
    })
  })

  describe('options re-evaluation', () => {
    it('does not refetch when the options change but the key does not', () => {
      const version = signal(1)
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { fixture } = mount(() => ({
        queryKey: ['same'],
        queryFn,
        // Read in the options but not part of the key.
        retry: version(),
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      // staleTime defaults to 0, so the data is stale: a refetch here could
      // only come from the options object having been rebuilt.
      version.set(2)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('uses the latest options when the key does change', fakeAsync(() => {
      const id = signal(1)
      const retry = signal(0)
      // Item 2 is down, so retry decides how often it's asked for.
      const fetchItem = jasmine
        .createSpy('fetchItem')
        .and.callFake((item: number) =>
          item === 1 ? of(1) : throwError(() => new Error('down')),
        )
      const { fixture } = mount(() => ({
        queryKey: ['item', id()],
        queryFn: () => fetchItem(id()),
        retry: retry(),
        retryDelay: 10,
      }))

      retry.set(5)
      id.set(2)
      fixture.detectChanges()
      tick(50)

      // Item 1 on mount; item 2 once, then the 5 retries the new options ask
      // for.
      expect(fetchItem.calls.allArgs().flat()).toEqual([1, 2, 2, 2, 2, 2, 2])
    }))
  })

  describe('reactive query key', () => {
    it('switches to a new query when the key changes', () => {
      const id = signal(1)
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(`v${id()}`))
      const { fixture, result } = mount(() => ({
        queryKey: ['item', id()],
        queryFn,
      }))

      expect(result.data()).toBe('v1')

      id.set(2)
      fixture.detectChanges()

      expect(result.data()).toBe('v2')
      // The previous query stays cached under its own key.
      expect(client.getQueryData(['item', 1])).toBe('v1')
    })

    it('re-points observers when the key changes', () => {
      const id = signal(1)
      const { fixture } = mount(() => ({
        queryKey: ['k', id()],
        queryFn: () => of(id()),
        staleTime: Infinity,
      }))

      const cache = client.getQueryCache()

      expect(cache.get(['k', 1])?.observerCount).toBe(1)

      id.set(2)
      fixture.detectChanges()

      expect(cache.get(['k', 1])?.observerCount).toBe(0)
      expect(cache.get(['k', 2])?.observerCount).toBe(1)
    })
  })

  describe('shared cache', () => {
    it('two observers of the same key share one fetch and one query', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('x'))
      const a = mount(() => ({
        queryKey: ['s'],
        queryFn,
        staleTime: Infinity,
      }))
      const b = mount(() => ({
        queryKey: ['s'],
        queryFn,
        staleTime: Infinity,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(a.result.data()).toBe('x')
      expect(b.result.data()).toBe('x')
      expect(client.getQueryCache().get(['s'])?.observerCount).toBe(2)
    })

    it('removes its observer when the host is destroyed', () => {
      const { fixture } = mount(() => ({
        queryKey: ['d'],
        queryFn: () => of(1),
        staleTime: Infinity,
      }))

      const query = client.getQueryCache().get(['d'])

      expect(query?.observerCount).toBe(1)

      fixture.destroy()

      expect(query?.observerCount).toBe(0)
    })
  })

  // queryFn is called with the key of the query it fetches and a signal: one
  // per fetch, for all its attempts, aborted only when the fetch is stopped
  // (see below).
  describe('the context queryFn gets', () => {
    it('holds the key of the query it fetches, after a key switch too', () => {
      const keys: QueryKey[] = []
      const { fixture, value } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: ({ queryKey }) => {
            keys.push(queryKey)

            return of(`todo ${id()}`)
          },
        }),
        1,
      )

      value.set(2)
      fixture.detectChanges()

      expect(keys).toEqual([
        ['todo', 1],
        ['todo', 2],
      ])
    })

    it('gives every attempt of a fetch the same signal', fakeAsync(() => {
      const contexts: QueryFunctionContext[] = []
      const { queryFn, fail } = requests<string>()

      mount(() => ({
        queryKey: ['todos'],
        queryFn: (context) => {
          contexts.push(context)

          return queryFn()
        },
        retry: 1,
        retryDelay: 100,
      }))
      fail(new Error('down'))
      tick(100)

      expect(contexts.length).toBe(2)
      expect(contexts[1].signal).toBe(contexts[0].signal)
      expect(contexts[0].signal.aborted).toBe(false)
    }))

    it('leaves the signal of a fetch that is done alone, as the component leaves after it too', () => {
      const contexts: QueryFunctionContext[] = []
      const { fixture, value } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: (context) => {
            contexts.push(context)

            return id() === 1
              ? of('todo 1')
              : throwError(() => new Error('down'))
          },
          retry: false,
        }),
        1,
      )

      // Todo 1 lands, todo 2 fails, and the component goes away.
      value.set(2)
      fixture.detectChanges()
      fixture.destroy()

      expect(contexts.map(({ signal }) => signal.aborted)).toEqual([
        false,
        false,
      ])
    })

    it('leaves the signal alone when another component joins the fetch', fakeAsync(() => {
      const { queryFn, requests, signals } = fetchRequests<string>()
      // The second component joins the request the first one started.
      const { results } = mountMany(2, () => ({ queryKey: ['todos'], queryFn }))

      expect(signals.length).toBe(1)
      expect(signals[0].aborted).toBe(false)

      requests[0].resolve('a')
      flushMicrotasks()

      expect(results.map((result) => result.data())).toEqual(['a', 'a'])
    }))

    it('leaves the signal alone when data is written during the fetch', fakeAsync(() => {
      const { queryFn, requests, signals } = fetchRequests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      // E.g. an optimistic update while the list loads.
      client.setQueryData(['todos'], 'written')

      expect(signals[0].aborted).toBe(false)

      requests[0].resolve('response')
      flushMicrotasks()

      expect(result.data()).toBe('response')
    }))
  })

  // The last component showing a query leaves while its request is in
  // flight: it's destroyed, or its key moves on. Unsubscribing aborts an
  // Observable request, so that one stops, and so does a promise made with
  // the signal queryFn is handed. Any other promise can't be aborted: its
  // request runs to the end, and the response is kept for whoever shows the
  // key next. Nobody is left to want a failure tried again.
  describe('leaving while a request is in flight', () => {
    describe('with an Observable', () => {
      it('aborts the request and goes back to how it was before it', () => {
        const { queryFn, inFlight, cancelled } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        fixture.destroy()

        expect(cancelled()).toBe(1)
        expect(inFlight()).toBe(0)
        expect(client.getQueryCache().get(['todos'])?.state()).toEqual(
          jasmine.objectContaining({ status: 'pending', fetchStatus: 'idle' }),
        )
      })

      it('aborts the request of the key it moves away from', () => {
        const { queryFn, inFlight, cancelled } = requests<string>()
        const { fixture, value } = mount(
          (id) => ({ queryKey: ['todo', id()], queryFn }),
          1,
        )

        value.set(2)
        fixture.detectChanges()

        // Todo 1's request is aborted, todo 2's is in flight.
        expect(cancelled()).toBe(1)
        expect(inFlight()).toBe(1)
      })

      it('keeps the request of the key it moves to when the key it left changes', () => {
        const { queryFn, inFlight } = requests<string>()
        const { fixture, value } = mount(
          (id) => ({ queryKey: ['todo', id()], queryFn }),
          1,
        )

        value.set(2)
        fixture.detectChanges()
        // Todo 1 changes after the component has left it, as when a save
        // writes it.
        client.setQueryData(['todo', 1], 'todo 1')
        fixture.detectChanges()

        expect(inFlight()).toBe(1)
      })

      it('stops waiting for a retry at once', fakeAsync(() => {
        const { queryFn, fail } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 3,
          retryDelay: 100,
        }))

        fail(new Error('down'))
        tick(50)
        fixture.destroy()

        expect(client.isFetching()).toBe(0)

        tick(1000)

        expect(queryFn).toHaveBeenCalledTimes(1)
      }))

      it('aborts the signal it made the request with', () => {
        const contexts: QueryFunctionContext[] = []
        const { queryFn } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn: (context) => {
            contexts.push(context)

            return queryFn()
          },
        }))

        fixture.destroy()

        expect(contexts[0].signal.aborted).toBe(true)
      })
    })

    describe('with a promise', () => {
      it('keeps the response and shows it at once when the key is shown again', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const options = (): QueryOptions<string> => ({
          queryKey: ['todos'],
          queryFn,
        })

        // The user leaves the page before the list loads...
        mount(options).fixture.destroy()
        requests[0].resolve('a')
        flushMicrotasks()

        // ...and comes back to it.
        const { result } = mount(options)

        expect(result.data()).toBe('a')
        expect(result.isLoading()).toBe(false)
      }))

      it('keeps the response of the key it moves away from', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const { fixture, result, value } = mount(
          (id) => ({ queryKey: ['todo', id()], queryFn }),
          1,
        )

        // The user picks todo 2 before todo 1 loads...
        value.set(2)
        fixture.detectChanges()
        requests[0].resolve('todo 1')
        requests[1].resolve('todo 2')
        flushMicrotasks()

        // ...then goes back to todo 1.
        value.set(1)
        fixture.detectChanges()

        expect(result.data()).toBe('todo 1')
      }))

      it('joins the request when the key is shown again before it lands, retries included', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const options = (): QueryOptions<string> => ({
          queryKey: ['todos'],
          queryFn,
          retry: 1,
          retryDelay: 100,
        })

        mount(options).fixture.destroy()

        const { result } = mount(options)

        // It waits for the request in flight rather than sending another.
        expect(queryFn).toHaveBeenCalledTimes(1)

        // The component showing the key wants the data, so a failure is
        // tried again.
        requests[0].reject(new Error('down'))
        tick(100)

        expect(queryFn).toHaveBeenCalledTimes(2)

        requests[1].resolve('a')
        flushMicrotasks()

        expect(result.data()).toBe('a')
      }))

      it('counts as fetching until the response lands', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()

        mount(() => ({ queryKey: ['todos'], queryFn })).fixture.destroy()

        expect(client.isFetching()).toBe(1)

        requests[0].resolve('a')
        flushMicrotasks()

        expect(client.isFetching()).toBe(0)
      }))

      it("doesn't try a failure again once nothing shows the key", fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const error = new Error('down')

        mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 3,
          retryDelay: 100,
        })).fixture.destroy()
        requests[0].reject(error)
        flushMicrotasks()

        // It fails at once, with no wait for a retry.
        expect(client.getQueryCache().get(['todos'])?.state()).toEqual(
          jasmine.objectContaining({
            status: 'error',
            error,
            fetchStatus: 'idle',
          }),
        )

        tick(1000)

        expect(queryFn).toHaveBeenCalledTimes(1)
      }))

      it('fails with the last error once the wait for a retry is over, without trying again', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const error = new Error('down')
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 3,
          retryDelay: 100,
        }))

        // The first request fails, and the user leaves halfway through the
        // wait for the retry.
        requests[0].reject(error)
        tick(50)
        fixture.destroy()

        // The key may still be shown again in time for the retry.
        expect(client.isFetching()).toBe(1)

        tick(50)

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(client.getQueryCache().get(['todos'])?.state()).toEqual(
          jasmine.objectContaining({
            status: 'error',
            error,
            fetchFailureCount: 1,
            fetchStatus: 'idle',
          }),
        )
      }))

      it('counts a retry that fails once nothing shows the key, without trying again', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        // The same error both times, as a request kept in a variable gives:
        // the count can't rely on telling the two failures apart.
        const error = new Error('down')
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 3,
          retryDelay: 100,
        }))

        // The first request fails, and the user leaves while the retry is
        // in flight.
        requests[0].reject(error)
        tick(100)
        fixture.destroy()
        requests[1].reject(error)
        tick(100)

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(client.getQueryCache().get(['todos'])?.state()).toEqual(
          jasmine.objectContaining({
            status: 'error',
            error,
            fetchFailureCount: 2,
            fetchFailureReason: error,
            fetchStatus: 'idle',
          }),
        )
      }))

      it('tries again on schedule when the key is shown again during the wait for a retry', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const options = (): QueryOptions<string> => ({
          queryKey: ['todos'],
          queryFn,
          retry: 3,
          retryDelay: 100,
        })
        const { fixture } = mount(options)

        requests[0].reject(new Error('down'))
        tick(30)
        fixture.destroy()
        tick(20)

        const { result } = mount(options)

        // It joins the wait rather than sending a request at once...
        expect(queryFn).toHaveBeenCalledTimes(1)

        // ...and the retry goes out when it was due.
        tick(50)
        expect(queryFn).toHaveBeenCalledTimes(2)

        requests[1].resolve('a')
        flushMicrotasks()

        expect(result.data()).toBe('a')
      }))

      it('tries a failure of a later request again as usual', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()
        const options = (): QueryOptions<string> => ({
          queryKey: ['todos'],
          queryFn,
          retry: 1,
          retryDelay: 100,
        })

        mount(options).fixture.destroy()
        requests[0].resolve('a')
        flushMicrotasks()

        // Shown again, its stale data is refetched, and that request fails.
        mount(options)
        requests[1].reject(new Error('down'))
        tick(100)

        expect(queryFn).toHaveBeenCalledTimes(3)
      }))

      it('drops the response once cancelQueries() stops the request', fakeAsync(() => {
        const { queryFn, requests } = promiseRequests<string>()

        mount(() => ({ queryKey: ['todos'], queryFn })).fixture.destroy()
        client.cancelQueries({ queryKey: ['todos'] })
        requests[0].resolve('a')
        flushMicrotasks()

        expect(client.getQueryData(['todos'])).toBeUndefined()
        expect(client.isFetching()).toBe(0)
      }))
    })

    // Reading the signal tells the query that aborting it stops the request.
    describe('with a promise that reads its signal', () => {
      it('aborts the request and goes back to how it was before it', fakeAsync(() => {
        const { queryFn, signals } = fetchRequests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        fixture.destroy()
        flushMicrotasks()

        expect(signals[0].aborted).toBe(true)
        expect(client.isFetching()).toBe(0)
        expect(client.getQueryCache().get(['todos'])?.state()).toEqual(
          jasmine.objectContaining({
            status: 'pending',
            error: null,
            fetchStatus: 'idle',
          }),
        )
      }))

      it('aborts the request of the key it moves away from', fakeAsync(() => {
        const { queryFn, signals } = fetchRequests<string>()
        const { fixture, value } = mount(
          (id) => ({ queryKey: ['todo', id()], queryFn }),
          1,
        )

        value.set(2)
        fixture.detectChanges()
        flushMicrotasks()

        // Todo 1's request is aborted, todo 2's is in flight.
        expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
        expect(client.isFetching()).toBe(1)
      }))

      it('aborts a request that reads the signal only after awaiting something', fakeAsync(() => {
        const token = deferred<string>()
        const signals: AbortSignal[] = []
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          // E.g. it gets an auth token first, then makes the request.
          queryFn: async (context) => {
            await token.promise
            signals.push(context.signal)

            return new Promise<string>(() => {})
          },
        }))

        token.resolve('token')
        flushMicrotasks()
        fixture.destroy()

        expect(signals[0].aborted).toBe(true)
        expect(client.isFetching()).toBe(0)
      }))

      it('runs on as before when it reads the key but not the signal', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const options = (): QueryOptions<string> => ({
          queryKey: ['todos'],
          queryFn: ({ queryKey }) => api(queryKey),
        })

        mount(options).fixture.destroy()
        requests[0].resolve('a')
        flushMicrotasks()

        const { result } = mount(options)

        expect(api.calls.argsFor(0)).toEqual([['todos']])
        expect(result.data()).toBe('a')
      }))
    })
  })

  // A queryFn that reads its key's value when it runs, as
  // `() => api(this.id())` does, asks for whatever the signal holds by then.
  // A retry of a key must still ask for that key, whichever component's
  // queryFn it runs and wherever that component has moved by then. With no
  // queryFn left that asks for it, the retries stop.
  describe('retrying a key a component moved away from', () => {
    const retryOptions = { retry: 1, retryDelay: 100 }

    // A panel showing the todo its `id` input names: its queryFn reads the
    // input when it runs. Mounted on todo 1.
    function panel(
      api: (id: number) => Promise<string>,
      options: Partial<QueryOptions<string>> = {},
    ) {
      return mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => api(id()),
          ...retryOptions,
          ...options,
        }),
        1,
      )
    }

    // A component that shows todo 1 without fetching it, as a cache watcher
    // does with enabled: false. Its queryFn asks for todo 1, but a disabled
    // component doesn't fetch, so a retry doesn't run it either.
    function reader(api: (id: number) => Promise<string>) {
      return mount(() => ({
        queryKey: ['todo', 1],
        queryFn: () => api(1),
        enabled: false,
        ...retryOptions,
      }))
    }

    // A widget pinned to todo 1.
    function widget(api: (id: number) => Promise<string>) {
      return mount(() => ({
        queryKey: ['todo', 1],
        queryFn: () => api(1),
        ...retryOptions,
      }))
    }

    it('asks for the key the components still showing it are on', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const shown = panel(api)
      const pinned = widget(api)

      // Todo 1's request fails while both show it, and the panel moves on to
      // todo 2 before the retry.
      requests[0].reject(new Error('down'))
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      requests[1].resolve('todo 2')
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

      requests[2].resolve('todo 1')
      flushMicrotasks()

      expect(pinned.result.data()).toBe('todo 1')
    }))

    it('asks for that key when the component that joined the request last moved away', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const pinned = widget(api)
      const shown = panel(api)

      requests[0].reject(new Error('down'))
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      requests[1].resolve('todo 2')
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

      requests[2].resolve('todo 1')
      flushMicrotasks()

      expect(pinned.result.data()).toBe('todo 1')
    }))

    it('asks for that key when a component shows it after the one that started the request moved away', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const shown = panel(api)

      // The panel moves on to todo 2 while todo 1's request is in flight,
      // then a widget pinned to todo 1 shows up, and that request fails.
      shown.value.set(2)
      shown.fixture.detectChanges()

      const pinned = widget(api)

      requests[0].reject(new Error('down'))
      tick(100)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

      requests[2].resolve('todo 1')
      flushMicrotasks()

      expect(pinned.result.data()).toBe('todo 1')
    }))

    it('asks for that key when fetchQuery() waits for it after the component that started the request moved away', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const shown = panel(api)

      shown.value.set(2)
      shown.fixture.detectChanges()

      // E.g. hovering a link to todo 1 prefetches it, and todo 1's request
      // fails.
      const prefetched = settled(client.fetchQuery(['todo', 1], () => api(1)))

      requests[0].reject(new Error('down'))
      tick(100)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

      requests[2].resolve('todo 1')
      flushMicrotasks()

      expect(prefetched.value).toBe('todo 1')
    }))

    it('asks for that key when the disabled component that refetched it still shows it', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const shown = panel(api, { enabled: false })

      shown.result.refetch()
      requests[0].reject(new Error('down'))
      tick(100)

      expect(api.calls.allArgs()).toEqual([[1], [1]])

      requests[1].resolve('todo 1')
      flushMicrotasks()

      expect(shown.result.data()).toBe('todo 1')
    }))

    it('asks for that key when a disabled component refetches it as it moves there', fakeAsync(() => {
      const down = new Error('down')
      const api = jasmine
        .createSpy('api')
        .and.callFake(() => throwError(() => down))
      // The options read the id from a signal of their own, so refetch()
      // asks for the new key at once, while the component only moves there
      // once change detection runs its effects.
      const id = signal(1)
      const shown = mount(() => ({
        queryKey: ['todo', id()],
        queryFn: () => api(id()),
        enabled: false,
        ...retryOptions,
      }))

      // A click handler picks todo 2 and loads it, and the request fails
      // before change detection.
      id.set(2)
      shown.result.refetch()
      shown.fixture.detectChanges()
      tick(100)

      expect(api.calls.allArgs()).toEqual([[2], [2]])
      expect(shown.result.failureCount()).toBe(2)
    }))

    it('asks for that key when fetchQuery() asked for a refetch during the first load', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const down = new Error('down')
      const shown = panel(api)
      const watching = reader(api)
      // The refetch waits for the panel's first load, and fetchQuery() hands
      // its queryFn over for that load's retries meanwhile.
      const refetched = settled(
        client.fetchQuery(['todo', 1], () => api(1), {
          cancelRefetch: true,
          ...retryOptions,
        }),
      )

      requests[0].reject(down)
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      requests[1].resolve('todo 2')
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])
      expect(watching.result.failureCount()).toBe(1)

      requests[2].reject(down)
      flushMicrotasks()

      expect(refetched.error).toBe(down)
    }))

    it("asks for that key when fetchQuery() asked for a refetch during the first load after a component's refetch()", fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const down = new Error('down')

      // A prefetch makes the first load. Both the panel and fetchQuery() ask
      // for a refetch during it, and the one that runs once the load lands
      // is fetchQuery()'s, with its queryFn and its retries.
      settled(client.fetchQuery(['todo', 1], () => api(1)))

      const shown = panel(api, { enabled: false })

      reader(api)
      shown.result.refetch()

      const refetched = settled(
        client.fetchQuery(['todo', 1], () => api(1), {
          cancelRefetch: true,
          ...retryOptions,
        }),
      )

      requests[0].resolve('todo 1')
      flushMicrotasks()
      requests[1].reject(down)
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1], [1], [1]])

      requests[2].resolve('todo 1 again')
      flushMicrotasks()

      expect(refetched.value).toBe('todo 1 again')
    }))

    it('asks for that key with the queryFn of the component that joined last, disabled since, once the one that started the fetch moved away', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const shown = panel(api)
      // A component on todo 1 that joins the panel's request, then stops
      // fetching: it asked last, and its queryFn still asks for todo 1.
      const joined = mount(
        (on) => ({
          queryKey: ['todo', 1],
          queryFn: () => api(1),
          enabled: on(),
          ...retryOptions,
        }),
        true,
      )

      joined.value.set(false)
      joined.fixture.detectChanges()
      requests[0].reject(new Error('down'))
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      requests[1].resolve('todo 2')
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

      requests[2].resolve('todo 1')
      flushMicrotasks()

      expect(joined.result.data()).toBe('todo 1')
    }))

    // As when the last component leaves any fetch, though the prefetch's
    // queryFn still fetches the key.
    it('stops retrying a prefetch once the component that joined it, the last one on the key, moves on', fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const down = new Error('down')
      const prefetched = settled(
        client.fetchQuery(['todo', 1], () => api(1), retryOptions),
      )
      const shown = panel(api)

      requests[0].reject(down)
      tick(50)
      shown.value.set(2)
      shown.fixture.detectChanges()
      requests[1].resolve('todo 2')
      tick(100)

      expect(api.calls.allArgs()).toEqual([[1], [2]])
      expect(prefetched.error).toBe(down)
    }))

    // Once the component that asked for the fetch has moved on, its queryFn
    // asks for the next key, and a component that doesn't fetch the key has
    // none to lend: the retries stop, as when the last component leaves, and
    // the fetch fails with the last error, whatever started it. Unless a
    // fetchQuery() asked for it: its queryFn still fetches the key.
    describe('with only a disabled component left on it', () => {
      it('fails at once when the component moved on before its request failed', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[0].reject(down)
        flushMicrotasks()

        expect(watching.result.error()).toBe(down)
        expect(watching.result.isFetching()).toBe(false)
      }))

      // Waiting with refetch({ cancelRefetch: false }) joins the request as
      // the component, so once it has moved on its queryFn lends nothing.
      it('fails at once when the component that waited for the request with cancelRefetch: false moved on', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        shown.result.refetch({ cancelRefetch: false })
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[0].reject(down)
        flushMicrotasks()

        expect(api.calls.allArgs()).toEqual([[1], [2]])
        expect(watching.result.error()).toBe(down)
        expect(watching.result.isFetching()).toBe(false)
      }))

      it('fails the load of a component that went away', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        requests[0].reject(down)
        tick(50)
        shown.fixture.destroy()
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1]])
        expect(watching.result.error()).toBe(down)
      }))

      it("fails the component's load with the last error", fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        // Todo 1's request fails, and the panel moves on to todo 2 before
        // the retry.
        requests[0].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[1].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [2]])
        expect(watching.result.data()).toBeUndefined()
        expect(watching.result.error()).toBe(down)
        expect(watching.result.failureCount()).toBe(1)
      }))

      it('fails a refetch an invalidation started', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        requests[0].resolve('todo 1')
        flushMicrotasks()
        client.invalidateQueries({ queryKey: ['todo', 1] })
        requests[1].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[2].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [1], [2]])
        expect(watching.result.data()).toBe('todo 1')
        expect(watching.result.error()).toBe(down)
      }))

      it('fails a refetch on window focus', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        requests[0].resolve('todo 1')
        flushMicrotasks()
        leaveAndComeBack()
        requests[1].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[2].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [1], [2]])
        expect(watching.result.data()).toBe('todo 1')
        expect(watching.result.error()).toBe(down)
      }))

      it('fails a poll', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api, { refetchInterval: 1000 })
        const watching = reader(api)

        requests[0].resolve('todo 1')
        flushMicrotasks()
        tick(1000)
        requests[1].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[2].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [1], [2]])
        expect(watching.result.data()).toBe('todo 1')
        expect(watching.result.error()).toBe(down)

        // Stops polling todo 2.
        shown.fixture.destroy()
      }))

      it("fails a disabled component's refetch()", fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api, { enabled: false })
        const watching = reader(api)

        shown.result.refetch()
        requests[0].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1]])
        expect(watching.result.error()).toBe(down)
      }))

      it("retries a prefetch the component joined with the prefetch's queryFn", fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        // Hovering a link to todo 1 prefetches it, with a retry, and the
        // panel opened on todo 1 joins that request. The prefetch's queryFn
        // still fetches todo 1 once the panel has moved on.
        const prefetched = settled(
          client.fetchQuery(['todo', 1], () => api(1), retryOptions),
        )

        reader(api)

        const shown = panel(api)

        requests[0].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[1].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [2], [1]])

        requests[2].resolve('todo 1')
        flushMicrotasks()

        expect(prefetched.value).toBe('todo 1')
      }))

      it('fails the refetch a disabled component asked for during the first load', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')

        // A prefetch makes the first load. The panel's refetch() during it
        // queues one more fetch, made with the panel's queryFn once the load
        // lands.
        settled(client.fetchQuery(['todo', 1], () => api(1)))

        const shown = panel(api, { enabled: false })
        const watching = reader(api)

        shown.result.refetch()
        requests[0].resolve('todo 1')
        flushMicrotasks()
        requests[1].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [1]])
        expect(watching.result.data()).toBe('todo 1')
        expect(watching.result.error()).toBe(down)
      }))

      it('fails the refetch an invalidation queued during the first load', fakeAsync(() => {
        const { queryFn: api, requests } = promiseRequests<string>()
        const down = new Error('down')
        const shown = panel(api)
        const watching = reader(api)

        // The refetch goes out with the panel's queryFn once the load lands.
        client.invalidateQueries({ queryKey: ['todo', 1] })
        requests[0].resolve('todo 1')
        flushMicrotasks()
        requests[1].reject(down)
        tick(50)
        shown.value.set(2)
        shown.fixture.detectChanges()
        requests[2].resolve('todo 2')
        tick(50)

        expect(api.calls.allArgs()).toEqual([[1], [1], [2]])
        expect(watching.result.data()).toBe('todo 1')
        expect(watching.result.error()).toBe(down)
      }))
    })

    it("fails with the last error when the component's key moved on before its effects ran", fakeAsync(() => {
      const { queryFn: api, requests } = promiseRequests<string>()
      const down = new Error('down')
      // The options read the id from a signal of their own, so the key moves
      // on the moment it's set, while the component shows todo 1 until
      // change detection runs its effects. In an app without zone.js, a
      // timer that sets it as the retry comes due, a debounce say, runs
      // before change detection does.
      const id = signal(1)
      const shown = mount(() => ({
        queryKey: ['todo', id()],
        queryFn: () => api(id()),
        ...retryOptions,
      }))

      requests[0].reject(down)
      tick(50)
      id.set(2)
      tick(50)

      expect(api.calls.allArgs()).toEqual([[1]])
      expect(shown.result.error()).toBe(down)
    }))
  })

  describe('after removeQueries', () => {
    // A component showing the removed key may keep what it shows: nothing
    // puts the key back on its own. Once something does, it shows what the
    // cache holds, as after a key change.

    it('keeps its data and brings nothing back on its own', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        // At the default staleTime the data is stale at once, so anything
        // that refetched it after the removal would show up.
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(result.data()).toBe('v1')
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryCache().get(['todo', 1])).toBeUndefined()
    })

    it('loads the key again once its options run again, even with no option changed', () => {
      // Read by the options, though no option depends on it.
      const unrelated = signal(0)
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount((id) => {
        unrelated()

        return { queryKey: ['todo', id()], queryFn, staleTime: Infinity }
      }, 1)

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      unrelated.set(1)
      fixture.detectChanges()

      // The key is back as a new entry, with no data for staleTime to keep.
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.isPending()).toBe(true)
      expect(result.data()).toBeUndefined()

      resolve('v2')
      fixture.detectChanges()

      expect(result.data()).toBe('v2')
      expect(client.getQueryData(['todo', 1])).toBe('v2')
    })

    it('stays without data when removed during its first load', () => {
      const { queryFn, inFlight, cancelled } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      // The removal cancels the request, and nothing sends another.
      expect(cancelled()).toBe(1)
      expect(inFlight()).toBe(0)
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.isPending()).toBe(true)
      expect(result.isFetching()).toBe(false)
    })

    it('shows the refetched data once refetch() brings the key back', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      result.refetch()
      fixture.detectChanges()
      resolve('v2')
      fixture.detectChanges()

      expect(result.data()).toBe('v2')
      expect(client.getQueryData(['todo', 1])).toBe('v2')
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('shows what setQueryData writes', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      client.setQueryData(['todo', 1], 'edited')
      fixture.detectChanges()

      expect(result.data()).toBe('edited')
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('keeps what it shows when setQueryData writes nothing', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      // Updates the todo only if it's cached: after the removal, it isn't.
      client.setQueryData<string>(['todo', 1], (todo) => todo?.toUpperCase())
      fixture.detectChanges()

      expect(result.data()).toBe('v1')
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryCache().get(['todo', 1])).toBeUndefined()
    })

    it('refetches on invalidateQueries once the key is back', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      client.setQueryData(['todo', 1], 'edited')
      fixture.detectChanges()
      client.invalidateQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)

      resolve('v2')
      fixture.detectChanges()

      expect(result.data()).toBe('v2')
    })

    it('shows the same data as a component mounted after the removal', () => {
      const { queryFn, resolve } = requests<string>()
      const options = (id: Signal<number>): QueryOptions<string> => ({
        queryKey: ['todo', id()],
        queryFn,
        staleTime: Infinity,
      })
      const a = mount(options, 1)

      resolve('v1')
      a.fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      a.fixture.detectChanges()

      // The new component fetches the key; its request is still in flight
      // when the first one follows the key, which sends none of its own.
      const b = mount(options, 1)

      a.fixture.detectChanges()
      resolve('v2')
      a.fixture.detectChanges()
      b.fixture.detectChanges()

      expect(a.result.data()).toBe('v2')
      expect(b.result.data()).toBe('v2')
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('follows the key back with every component on it, in one request', () => {
      const { queryFn, inFlight, resolve } = requests<string>()
      const { fixture, results } = mountMany(
        3,
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      results[0].refetch()
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(inFlight()).toBe(1)

      resolve('v2')
      fixture.detectChanges()

      expect(results.map((result) => result.data())).toEqual(['v2', 'v2', 'v2'])
    })

    it('keeps the removed data as previous data while the key reloads', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          staleTime: Infinity,
          placeholderData: keepPreviousData,
        }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.detectChanges()
      result.refetch()
      fixture.detectChanges()

      expect(result.data()).toBe('v1')
      expect(result.isPlaceholderData()).toBe(true)
      expect(result.isFetching()).toBe(true)

      resolve('v2')
      fixture.detectChanges()

      expect(result.data()).toBe('v2')
      expect(result.isPlaceholderData()).toBe(false)
    })

    it('seeds initialData into the entry it follows, as on a key change', () => {
      const { queryFn, resolve } = requests<string>()
      const a = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, initialData: 'seed' }),
        1,
      )

      // The seed is stale at once: replaced by the fetch on mount.
      resolve('v1')
      a.fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      a.fixture.detectChanges()

      // Another component brings the key back with a request in flight.
      mount((id) => ({ queryKey: ['todo', id()], queryFn }), 1)
      a.fixture.detectChanges()

      expect(a.result.data()).toBe('seed')
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('seeds initialData into the entry it follows while it is disabled', () => {
      // A disabled component asks for no fetch, which would seed the entry
      // when it resolves the key: following the entry is all that seeds it.
      const { queryFn, inFlight } = requests<string>()
      const a = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          initialData: 'seed',
          enabled: false,
        }),
        1,
      )

      expect(a.result.data()).toBe('seed')

      client.removeQueries({ queryKey: ['todo', 1] })
      a.fixture.detectChanges()

      // Another component brings the key back with a request in flight.
      mount((id) => ({ queryKey: ['todo', id()], queryFn }), 1)
      a.fixture.detectChanges()

      expect(inFlight()).toBe(1)
      expect(client.getQueryData(['todo', 1])).toBe('seed')
      expect(a.result.data()).toBe('seed')
    })

    it('polls the key back into the cache', fakeAsync(() => {
      const { queryFn, starts } = timed(30)
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, refetchInterval: 100 }),
        1,
      )

      elapse(50, fixture)
      client.removeQueries({ queryKey: ['todo', 1] })
      // The next poll is due 100 ms after the response at 30.
      elapse(150, fixture)

      expect(starts).toEqual([0, 130])
      expect(client.getQueryData(['todo', 1])).toBe(2)
      expect(result.data()).toBe(2)

      fixture.destroy()
    }))

    it('polls once per interval with a component mounted after the removal', fakeAsync(() => {
      const { queryFn, starts } = timed(30)
      const options = (id: Signal<number>): QueryOptions<number> => ({
        queryKey: ['todo', id()],
        queryFn,
        refetchInterval: 100,
      })
      const a = mount(options, 1)

      elapse(50, a.fixture)
      client.removeQueries({ queryKey: ['todo', 1] })

      // It fetches the key at once, and both poll it from then on.
      const b = mount(options, 1)

      elapse(400, a.fixture, b.fixture)

      // 100 ms after each response at 80, 210 and 340.
      expect(starts).toEqual([0, 50, 180, 310, 440])
      expect(a.result.data()).toBe(b.result.data())

      a.fixture.destroy()
      b.fixture.destroy()
    }))

    it('shows nothing once a sign-out removes the key it is gated on', () => {
      const signedIn = signal(true)
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          enabled: signedIn(),
        }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      signedIn.set(false)
      client.removeQueries()
      fixture.detectChanges()

      expect(result.data()).toBeUndefined()
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    // The query the cache dropped is done with: no timer waits to collect it
    // once the component that still showed it goes away.
    it('leaves no timer of the dropped query behind once it goes away', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { fixture } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.removeQueries({ queryKey: ['todo', 1] })
      fixture.destroy()

      // Nothing is left to run, so flush() has no time to move on.
      expect(flush()).toBe(0)
    }))
  })

  describe('after clear()', () => {
    // clear() removes every query, as removeQueries() does.

    it('keeps its data, then shows what the cache holds once the key is back', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: Infinity }),
        1,
      )

      resolve('v1')
      fixture.detectChanges()
      client.clear()
      fixture.detectChanges()

      expect(result.data()).toBe('v1')
      expect(client.getQueryData(['todo', 1])).toBeUndefined()

      client.setQueryData(['todo', 1], 'edited')
      fixture.detectChanges()

      expect(result.data()).toBe('edited')
      expect(queryFn).toHaveBeenCalledTimes(1)
    })
  })

  describe('initialData', () => {
    it('renders success immediately and skips fetch when fresh', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const { result } = mount(() => ({
        queryKey: ['id'],
        queryFn,
        initialData: 'init',
        staleTime: Infinity,
      }))

      expect(result.status()).toBe('success')
      expect(result.data()).toBe('init')
      expect(queryFn).not.toHaveBeenCalled()
    })

    it('shows initialData while background-refetching stale data', fakeAsync(() => {
      const subject = new Subject<string>()
      const { result } = mount(() => ({
        queryKey: ['id2'],
        queryFn: () => subject,
        initialData: 'init',
      }))

      // staleTime defaults to 0 → the seed is stale at once → background
      // refetch, but the seeded data is shown meanwhile.
      expect(result.isSuccess()).toBe(true)
      expect(result.data()).toBe('init')
      expect(result.isFetching()).toBe(true)
      expect(result.isLoading()).toBe(false)

      subject.next('fresh')
      subject.complete()
      tick()

      expect(result.data()).toBe('fresh')
    }))

    it('honours staleTime for the seed (no refetch while fresh)', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const { result } = mount(() => ({
        queryKey: ['id3'],
        queryFn,
        initialData: 'init',
        staleTime: 60_000,
      }))

      // The seed is stamped with the current time, so staleTime applies to it.
      expect(result.data()).toBe('init')
      expect(queryFn).not.toHaveBeenCalled()
    })

    it('refetches when initialDataUpdatedAt says the seed is old', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const { result } = mount(() => ({
        queryKey: ['id4'],
        queryFn,
        initialData: 'init',
        initialDataUpdatedAt: Date.now() - 120_000, // two minutes ago
        staleTime: 60_000,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('fetched')
    })

    it('seeds each new key, not just the first one', () => {
      // The fetch never resolves, so the data shown can only be the seed.
      const { fixture, result, value } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => new Subject<string>(),
          initialData: () => `seed-${id()}`,
        }),
        1,
      )

      expect(result.data()).toBe('seed-1')

      value.set(2)
      fixture.detectChanges()

      expect(result.data()).toBe('seed-2')
      expect(result.isSuccess()).toBe(true)
    })

    it('seeds a key that another component is loading for the first time', () => {
      const { queryFn } = requests<string>()
      const loading = mount(() => ({ queryKey: ['todo'], queryFn }))

      expect(loading.result.isLoading()).toBe(true)

      const seeded = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        initialData: 'seed',
      }))

      // One query: both show the seed while the first load runs on.
      expect(seeded.result.data()).toBe('seed')
      expect(loading.result.data()).toBe('seed')
      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    // A function that returns undefined has nothing to seed: the query loads
    // as if it had no initialData. That's how a detail query seeded from a
    // cached list skips a row the list lacks, or a list too old to trust.

    it('stays pending and fetches when the function returns undefined', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        initialData: () => undefined,
      }))

      expect(result.status()).toBe('pending')
      expect(result.isLoading()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(1)

      resolve('fetched')

      expect(result.data()).toBe('fetched')
    })

    it('fetches despite a staleTime when the function returns undefined', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        initialData: () => undefined,
        // Nothing was seeded, so there's nothing to keep fresh.
        staleTime: 60_000,
      }))

      expect(result.status()).toBe('pending')
      expect(result.isLoading()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(1)

      resolve('fetched')

      expect(result.data()).toBe('fetched')
    })

    it('seeds a row from a cached list and loads one the list lacks', () => {
      const { queryFn, resolve } = requests<Todo>()

      client.setQueryData<Todo[]>(['todos'], [{ id: 1, title: 'listed' }])

      // Explicit TData: a seed function that may return undefined must
      // type-check.
      const { fixture, result, value } = mount<Todo>(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          initialData: () =>
            client
              .getQueryData<Todo[]>(['todos'])
              ?.find((todo) => todo.id === id()),
          staleTime: 60_000,
        }),
        1,
      )

      expect(result.data()).toEqual({ id: 1, title: 'listed' })
      expect(queryFn).not.toHaveBeenCalled()

      value.set(3)
      fixture.detectChanges()

      expect(result.status()).toBe('pending')
      expect(result.isLoading()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(1)

      resolve({ id: 3, title: 'fetched' })

      expect(result.data()).toEqual({ id: 3, title: 'fetched' })
    })

    it('seeds from a list only while it is fresh', fakeAsync(() => {
      const { queryFn, resolve } = requests<Todo>()

      client.setQueryData<Todo[]>(
        ['todos'],
        [
          { id: 1, title: 'listed' },
          { id: 2, title: 'listed' },
        ],
      )

      const { fixture, result, value } = mount<Todo>(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          // Older than 10 s? Don't seed: fetch instead.
          initialData: () => {
            const list = client.getQueryState<Todo[]>(['todos'])

            if (Date.now() - (list?.dataUpdatedAt ?? 0) > 10_000)
              return undefined

            return list?.data?.find((todo) => todo.id === id())
          },
        }),
        1,
      )

      expect(result.data()).toEqual({ id: 1, title: 'listed' })

      tick(20_000)
      value.set(2)
      fixture.detectChanges()

      expect(result.status()).toBe('pending')
      expect(result.isLoading()).toBe(true)

      resolve({ id: 2, title: 'fetched' })

      expect(result.data()).toEqual({ id: 2, title: 'fetched' })
    }))

    it('seeds null: only undefined means no initial data', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of('fetched'))
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        initialData: () => null,
        staleTime: Infinity,
      }))

      expect(result.status()).toBe('success')
      expect(result.data()).toBeNull()
      expect(queryFn).not.toHaveBeenCalled()
    })

    it("doesn't call the function for a key that already has data", () => {
      const initialData = jasmine
        .createSpy('initialData')
        .and.returnValue('seed')

      client.setQueryData(['todo'], 'cached')

      const { fixture, result, value } = mount((filter) => {
        // Read only so that changing it re-evaluates the options.
        filter()

        return {
          queryKey: ['todo'],
          queryFn: () => of('fetched'),
          initialData,
          staleTime: Infinity,
        }
      }, 'a')

      value.set('b')
      fixture.detectChanges()

      expect(result.data()).toBe('cached')
      expect(initialData).not.toHaveBeenCalled()
    })

    it("doesn't seed a key whose data is null: only undefined means no data", () => {
      client.setQueryData<string | null>(['todo'], null)

      const { result } = mount<string | null>(() => ({
        queryKey: ['todo'],
        queryFn: () => new Subject<string | null>(),
        initialData: 'seed',
      }))

      expect(result.data()).toBeNull()
    })

    // A query whose fetch failed before it had any data has none to show
    // either, so it's seeded as a new one is. Say a detail opened while
    // offline is opened again once the list has loaded.
    describe('a key whose last fetch failed before it had data', () => {
      // Shows the key in a component whose request fails, then leaves: the
      // query stays in the cache, in 'error' with no data.
      function failedEarlier(key: QueryKey): void {
        const { fixture, result } = mount(() => ({
          queryKey: key,
          queryFn: () => throwError(() => new Error('offline')),
          retry: false,
        }))

        expect(result.status()).toBe('error')
        fixture.destroy()
      }

      it('is seeded, and refetched in the background', () => {
        failedEarlier(['todo', 1])

        const { queryFn } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todo', 1],
          queryFn,
          initialData: 'from the list',
        }))

        expect(result.status()).toBe('success')
        expect(result.data()).toBe('from the list')
        expect(result.error()).toBeNull()
        // The seed is stale at the default staleTime: it shows while the
        // refetch runs.
        expect(result.isFetching()).toBe(true)
        expect(result.isLoading()).toBe(false)
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('shows a row from a list that has loaded since, even when the request fails again', () => {
        const error = new Error('offline')
        const detail = (id: Signal<number>): QueryOptions<Todo> => ({
          queryKey: ['todo', id()],
          queryFn: () => throwError(() => error),
          retry: false,
          initialData: () =>
            client
              .getQueryData<Todo[]>(['todos'])
              ?.find((todo) => todo.id === id()),
        })

        // Opened before the list loaded: nothing to seed, and the request
        // fails.
        const first = mount<Todo>(detail, 1)

        expect(first.result.status()).toBe('error')
        first.fixture.destroy()

        client.setQueryData<Todo[]>(['todos'], [{ id: 1, title: 'listed' }])

        const { result } = mount<Todo>(detail, 1)

        expect(result.data()).toEqual({ id: 1, title: 'listed' })
        expect(result.error()).toBe(error)
      })

      it("isn't refetched while the seed is fresh", () => {
        failedEarlier(['todo', 1])

        const queryFn = jasmine
          .createSpy('queryFn')
          .and.returnValue(of('fetched'))
        const { result } = mount(() => ({
          queryKey: ['todo', 1],
          queryFn,
          initialData: 'from the list',
          staleTime: 60_000,
        }))

        expect(result.data()).toBe('from the list')
        expect(queryFn).not.toHaveBeenCalled()
      })

      it('is seeded when the component switches back to it', () => {
        const { queryFn, fail } = requests<Todo>()
        const { fixture, result, value } = mount<Todo>(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn,
            retry: false,
            initialData: () =>
              client
                .getQueryData<Todo[]>(['todos'])
                ?.find((todo) => todo.id === id()),
          }),
          1,
        )

        fail(new Error('offline'))

        expect(result.status()).toBe('error')

        value.set(2)
        fixture.detectChanges()
        client.setQueryData<Todo[]>(['todos'], [{ id: 1, title: 'listed' }])
        value.set(1)
        fixture.detectChanges()

        expect(result.status()).toBe('success')
        expect(result.data()).toEqual({ id: 1, title: 'listed' })
        expect(result.isFetching()).toBe(true)
      })

      it("isn't seeded once it has data, even if its refetch failed", () => {
        client.setQueryData(['todo', 1], 'cached')

        const first = mount<string>(() => ({
          queryKey: ['todo', 1],
          queryFn: () => throwError(() => new Error('offline')),
          retry: false,
        }))

        expect(first.result.status()).toBe('error')
        first.fixture.destroy()

        const initialData = jasmine
          .createSpy('initialData')
          .and.returnValue('seed')
        const { result } = mount(() => ({
          queryKey: ['todo', 1],
          queryFn: () => new Subject<string>(),
          initialData,
        }))

        expect(result.data()).toBe('cached')
        expect(initialData).not.toHaveBeenCalled()
      })

      it('loads as it does now when the function returns undefined', () => {
        failedEarlier(['todo', 1])

        const { queryFn } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todo', 1],
          queryFn,
          initialData: () => undefined,
          // Nothing was seeded, so there's nothing to keep fresh.
          staleTime: 60_000,
        }))

        expect(result.status()).toBe('pending')
        expect(result.isLoading()).toBe(true)
        expect(queryFn).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe('placeholderData', () => {
    it('shows placeholder as success while pending, then real data', fakeAsync(() => {
      const subject = new Subject<string>()
      const { result } = mount(() => ({
        queryKey: ['ph'],
        queryFn: () => subject,
        placeholderData: 'placeholder',
      }))

      expect(result.status()).toBe('success')
      expect(result.data()).toBe('placeholder')
      expect(result.isPlaceholderData()).toBe(true)
      expect(result.isPending()).toBe(false)
      // The real fetch is still in flight; only the loading flag is masked.
      expect(result.isFetching()).toBe(true)
      expect(result.isLoading()).toBe(false)

      subject.next('real')
      subject.complete()
      tick()

      expect(result.data()).toBe('real')
      expect(result.isPlaceholderData()).toBe(false)
    }))

    it('does not write the placeholder to the cache', () => {
      mount(() => ({
        queryKey: ['ph-cache'],
        queryFn: () => new Subject<string>(),
        placeholderData: 'placeholder',
      }))

      expect(client.getQueryData(['ph-cache'])).toBeUndefined()
      expect(client.getQueryState(['ph-cache'])?.status).toBe('pending')
    })

    it('keepPreviousData keeps the old page while the next one loads', fakeAsync(() => {
      const page = signal(1)
      const subjects = new Map<number, Subject<string>>()
      const queryFn = jasmine.createSpy('queryFn').and.callFake(() => {
        const subject = new Subject<string>()

        subjects.set(page(), subject)

        return subject
      })

      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        placeholderData: keepPreviousData,
      }))

      subjects.get(1)!.next('page1')
      subjects.get(1)!.complete()
      tick()

      expect(result.data()).toBe('page1')

      page.set(2)
      fixture.detectChanges()

      // Page 2 is pending, but page 1 stays visible as placeholder.
      expect(result.data()).toBe('page1')
      expect(result.isPlaceholderData()).toBe(true)
      expect(result.isPending()).toBe(false)
      expect(result.isFetching()).toBe(true)

      subjects.get(2)!.next('page2')
      subjects.get(2)!.complete()
      tick()

      expect(result.data()).toBe('page2')
      expect(result.isPlaceholderData()).toBe(false)
    }))

    it('feeds the latest defined data to the placeholder function across keys', fakeAsync(() => {
      const page = signal(1)
      const subjects = new Map<number, Subject<string>>()
      const { fixture, result } = mount(() => ({
        queryKey: ['t', page()],
        queryFn: () => {
          const subject = new Subject<string>()

          subjects.set(page(), subject)

          return subject
        },
        placeholderData: keepPreviousData,
      }))

      subjects.get(1)!.next('page1')
      subjects.get(1)!.complete()
      tick()

      // Page 2 never resolves; page 3 must still fall back to page 1's data.
      page.set(2)
      fixture.detectChanges()
      page.set(3)
      fixture.detectChanges()

      expect(result.data()).toBe('page1')
      expect(result.isPlaceholderData()).toBe(true)
    }))

    it('lets the function read error() of its own query', () => {
      const { queryFn } = requests<string>()

      @Component({ template: '' })
      class Host {
        readonly todo: QueryResult<string> = injectQuery(() => ({
          queryKey: ['todo'],
          queryFn,
          placeholderData: () => (this.todo.error() ? undefined : 'loading'),
        }))
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()

      const { todo } = fixture.componentInstance

      expect(todo.error()).toBeNull()
      expect(todo.data()).toBe('loading')
    })

    it('passes the function the query that the component left, along with its data: its key and its hash, its state, and the meta of its latest fetch', () => {
      const { queryFn, resolve } = requests<string[]>()
      const page = signal(1)
      const placeholderData = jasmine
        .createSpy('placeholderData')
        .and.callFake((previousData) => previousData)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        meta: { page: page() },
        placeholderData,
      }))

      // The first key has no query before it.
      expect(result.isPending()).toBe(true)
      expect(placeholderData).toHaveBeenCalledWith(undefined, undefined)

      resolve(['page 1'])
      page.set(2)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])
      expect(placeholderData).toHaveBeenCalledWith(['page 1'], {
        queryKey: ['todos', 1],
        queryHash: '["todos",1]',
        state: client.getQueryState(['todos', 1]),
        meta: { page: 1 },
      })
    })

    it('passes the last query that had data when the key in between never loaded', () => {
      const { queryFn, resolve } = requests<string[]>()
      const page = signal(1)
      const placeholderData = jasmine
        .createSpy('placeholderData')
        .and.callFake((previousData) => previousData)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        placeholderData,
      }))

      resolve(['page 1'])
      page.set(2)
      fixture.detectChanges()
      page.set(3)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])
      expect(placeholderData.calls.mostRecent().args[1]?.queryKey).toEqual([
        'todos',
        1,
      ])
    })

    it('passes the last query that had data when the first load of the key in between failed', () => {
      const { queryFn, resolve, fail } = requests<string[]>()
      const page = signal(1)
      const placeholderData = jasmine
        .createSpy('placeholderData')
        .and.callFake((previousData) => previousData)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        retry: false,
        placeholderData,
      }))

      resolve(['page 1'])
      page.set(2)
      fixture.detectChanges()
      fail(new Error('down'))
      page.set(3)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])
      expect(placeholderData.calls.mostRecent().args[1]?.queryKey).toEqual([
        'todos',
        1,
      ])
    })

    it('passes a query whose refetch failed, with the data it kept and its error', () => {
      const { queryFn, resolve, fail } = requests<string[]>()
      const page = signal(1)
      const down = new Error('down')
      const placeholderData = jasmine
        .createSpy('placeholderData')
        .and.callFake((previousData) => previousData)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        retry: false,
        placeholderData,
      }))

      resolve(['page 1'])
      void result.refetch()
      fail(down)
      page.set(2)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])

      const [previousData, previousQuery] =
        placeholderData.calls.mostRecent().args

      expect(previousData).toEqual(['page 1'])
      expect(previousQuery.state.status).toBe('error')
      expect(previousQuery.state.error).toBe(down)
    })

    it('passes the query as the component left it, though it changes later', () => {
      const { queryFn, resolve } = requests<string[]>()
      const page = signal(1)
      const staleTime = signal(0)
      const placeholderData = jasmine
        .createSpy('placeholderData')
        .and.callFake((previousData) => previousData)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos', page()],
        queryFn,
        staleTime: staleTime(),
        placeholderData,
      }))

      resolve(['page 1'])
      page.set(2)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])

      const left = client.getQueryState(['todos', 1])
      const asked = placeholderData.calls.count()

      // The page left behind is written to while the next one loads, and the
      // options change, so the function is asked again.
      client.setQueryData(['todos', 1], ['page 1, edited'])
      staleTime.set(60_000)
      fixture.detectChanges()

      expect(result.data()).toEqual(['page 1'])
      expect(placeholderData.calls.count()).toBeGreaterThan(asked)
      expect(placeholderData.calls.mostRecent().args).toEqual([
        ['page 1'],
        jasmine.objectContaining({ state: left }),
      ])
    })

    it('lets the function keep the rows of the previous page for the same filter, but not for another one', () => {
      const { queryFn, resolve } = requests<string[]>()
      const page = signal(1)
      const { fixture, result, value } = mount(
        (status) => ({
          queryKey: ['todos', status(), page()],
          queryFn,
          placeholderData: (previousData, previousQuery) =>
            previousQuery?.queryKey[1] === status() ? previousData : undefined,
        }),
        'open',
      )

      resolve(['open, page 1'])
      page.set(2)
      fixture.detectChanges()

      expect(result.data()).toEqual(['open, page 1'])
      expect(result.isPlaceholderData()).toBe(true)

      resolve(['open, page 2'])
      value.set('done')
      fixture.detectChanges()

      expect(result.isPending()).toBe(true)
      expect(result.data()).toBeUndefined()
    })

    it('stays pending when the placeholder function returns undefined', () => {
      const { result } = mount(() => ({
        queryKey: ['ph-undef'],
        queryFn: () => new Subject<string>(),
        // No previous data on first load → keepPreviousData yields undefined.
        placeholderData: keepPreviousData,
      }))

      expect(result.isPending()).toBe(true)
      expect(result.isLoading()).toBe(true)
      expect(result.data()).toBeUndefined()
      expect(result.isPlaceholderData()).toBe(false)
    })

    it('is ignored when initialData seeds the cache', () => {
      const { result } = mount(() => ({
        queryKey: ['ph-init'],
        queryFn: () => new Subject<string>(),
        initialData: 'init',
        placeholderData: 'placeholder',
        staleTime: Infinity,
      }))

      expect(result.data()).toBe('init')
      expect(result.isPlaceholderData()).toBe(false)
    })

    it("keeps the previous data while a key initialData can't seed loads", () => {
      const { queryFn, resolve } = requests<Todo>()

      client.setQueryData<Todo[]>(['todos'], [{ id: 1, title: 'listed' }])

      const { fixture, result, value } = mount(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn,
          initialData: () =>
            client
              .getQueryData<Todo[]>(['todos'])
              ?.find((todo) => todo.id === id()),
          placeholderData: keepPreviousData,
          staleTime: 60_000,
        }),
        1,
      )

      value.set(3)
      fixture.detectChanges()

      expect(result.data()).toEqual({ id: 1, title: 'listed' })
      expect(result.isPlaceholderData()).toBe(true)

      resolve({ id: 3, title: 'fetched' })

      expect(result.data()).toEqual({ id: 3, title: 'fetched' })
      expect(result.isPlaceholderData()).toBe(false)
    })

    it('drops the placeholder when the query errors', () => {
      const err = new Error('boom')
      const { result } = mount<string>(() => ({
        queryKey: ['ph-err'],
        queryFn: () => throwError(() => err),
        placeholderData: 'placeholder',
        retry: false,
      }))

      expect(result.isError()).toBe(true)
      expect(result.data()).toBeUndefined()
      expect(result.isPlaceholderData()).toBe(false)
    })
  })

  describe('dataUpdatedAt', () => {
    it('is 0 until the first response lands, then the time it landed', fakeAsync(() => {
      const { queryFn, resolve } = requests<number>()
      const { result } = mount(() => ({ queryKey: ['a'], queryFn }))

      expect(result.dataUpdatedAt()).toBe(0)

      tick(100)

      const landed = Date.now()

      resolve(1)

      expect(result.dataUpdatedAt()).toBe(landed)
    }))

    // null is data: the answer that there's nothing, as of that response.
    it('gives a null response its time too', fakeAsync(() => {
      const { queryFn, resolve } = requests<string | null>()
      const { result } = mount(() => ({ queryKey: ['a'], queryFn }))

      tick(100)

      const landed = Date.now()

      resolve(null)

      expect(result.data()).toBeNull()
      expect(result.dataUpdatedAt()).toBe(landed)
    }))

    it('moves when a refetch lands, even with the same data', fakeAsync(() => {
      const { queryFn, resolve } = requests<number[]>()
      const { result } = mount(() => ({ queryKey: ['a'], queryFn }))
      const first = Date.now()

      resolve([1, 2])

      const data = result.data()

      tick(100)
      result.refetch()

      // While the refetch is in flight, the data shown is still the first.
      expect(result.dataUpdatedAt()).toBe(first)

      resolve([1, 2])

      // The same data keeps its reference, but it's now as of this response.
      expect(result.data()).toBe(data)
      expect(result.dataUpdatedAt()).toBe(first + 100)
    }))

    it('stays put when a refetch fails', fakeAsync(() => {
      const { queryFn, resolve, fail } = requests<number>()
      const { result } = mount(() => ({
        queryKey: ['a'],
        queryFn,
        retry: false,
      }))
      const landed = Date.now()

      resolve(1)
      tick(100)
      result.refetch()
      fail(new Error('down'))

      // The data shown is still the one that landed first.
      expect(result.isError()).toBe(true)
      expect(result.data()).toBe(1)
      expect(result.dataUpdatedAt()).toBe(landed)
    }))

    it('stays put when a refetch is cancelled', fakeAsync(() => {
      const { queryFn, resolve } = requests<number>()
      const { result } = mount(() => ({ queryKey: ['a'], queryFn }))
      const landed = Date.now()

      resolve(1)
      tick(100)
      result.refetch()
      client.cancelQueries({ queryKey: ['a'] })

      expect(result.isFetching()).toBe(false)
      expect(result.dataUpdatedAt()).toBe(landed)
    }))

    it('is the time setQueryData wrote the data, even the same data', fakeAsync(() => {
      const { queryFn, resolve } = requests<number[]>()
      const { result } = mount(() => ({ queryKey: ['a'], queryFn }))

      resolve([1, 2])

      const data = result.data()

      tick(100)

      const written = Date.now()

      // A write that confirms the data keeps its reference, but dates it.
      client.setQueryData(['a'], [1, 2])

      expect(result.data()).toBe(data)
      expect(result.dataUpdatedAt()).toBe(written)
    }))

    it('is the time initialData is from: initialDataUpdatedAt, or when it was seeded', fakeAsync(() => {
      const seededAt = Date.now()
      const { created } = mountHost(() => ({
        seeded: injectQuery(() => ({
          queryKey: ['seeded'],
          queryFn: () => new Subject<number>(),
          initialData: 1,
        })),
        dated: injectQuery(() => ({
          queryKey: ['dated'],
          queryFn: () => new Subject<number>(),
          initialData: 1,
          initialDataUpdatedAt: seededAt - 60_000,
        })),
        datedByFunction: injectQuery(() => ({
          queryKey: ['dated-by-function'],
          queryFn: () => new Subject<number>(),
          initialData: 1,
          initialDataUpdatedAt: () => seededAt - 30_000,
        })),
        undatedByFunction: injectQuery(() => ({
          queryKey: ['undated-by-function'],
          queryFn: () => new Subject<number>(),
          initialData: 1,
          initialDataUpdatedAt: () => undefined,
        })),
      }))

      expect(created.seeded.dataUpdatedAt()).toBe(seededAt)
      expect(created.dated.dataUpdatedAt()).toBe(seededAt - 60_000)
      expect(created.datedByFunction.dataUpdatedAt()).toBe(seededAt - 30_000)
      expect(created.undatedByFunction.dataUpdatedAt()).toBe(seededAt)
    }))

    // A seed whose time is unknown, say read with Number() from a setting
    // that's missing, is as old as data gets: stale for any staleTime.
    it('keeps an initialDataUpdatedAt of 0', () => {
      const { result } = mount(() => ({
        queryKey: ['a'],
        queryFn: () => new Subject<number>(),
        initialData: 1,
        initialDataUpdatedAt: 0,
      }))

      expect(result.data()).toBe(1)
      expect(result.dataUpdatedAt()).toBe(0)
    })

    it('follows the page it shows, and is 0 while the previous page stands in', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result, value } = mount(
        (page) => ({
          queryKey: ['todos', page()],
          queryFn,
          placeholderData: keepPreviousData,
        }),
        1,
      )
      const page1At = Date.now()

      resolve('page 1')

      expect(result.dataUpdatedAt()).toBe(page1At)

      tick(100)
      value.set(2)
      fixture.detectChanges()

      // Page 1 stands in while page 2 loads, but it isn't page 2's data.
      expect(result.data()).toBe('page 1')
      expect(result.isPlaceholderData()).toBe(true)
      expect(result.dataUpdatedAt()).toBe(0)

      tick(100)

      const page2At = Date.now()

      resolve('page 2')

      expect(result.dataUpdatedAt()).toBe(page2At)

      value.set(1)
      fixture.detectChanges()

      // Back on page 1, refetching it: its data is from when it landed.
      expect(result.data()).toBe('page 1')
      expect(result.dataUpdatedAt()).toBe(page1At)
    }))

    it('refetches a query keyed on it with each update', fakeAsync(() => {
      const list = requests<string[]>()
      const summaryFn = jasmine
        .createSpy('summaryFn')
        .and.callFake(() => of('summary'))
      const { fixture, created } = mountHost((projectId: Signal<number>) => {
        const todos = injectQuery(() => ({
          queryKey: ['todos', projectId()],
          queryFn: list.queryFn,
        }))
        // A summary the server makes from the list: it follows each
        // update of the list, and waits for the first one.
        const summary = injectQuery(() => ({
          queryKey: ['todo-summary', projectId(), todos.dataUpdatedAt()],
          queryFn: summaryFn,
          enabled: todos.dataUpdatedAt() > 0,
        }))

        return { todos, summary }
      }, 7)

      expect(summaryFn).not.toHaveBeenCalled()

      list.resolve(['Buy milk'])
      fixture.detectChanges()

      expect(summaryFn).toHaveBeenCalledTimes(1)

      // A refetch that brings the same list dates it anew.
      tick(100)
      created.todos.refetch()
      list.resolve(['Buy milk'])
      fixture.detectChanges()

      expect(summaryFn).toHaveBeenCalledTimes(2)

      // So does a write.
      tick(100)
      client.setQueryData<string[]>(['todos', 7], [])
      fixture.detectChanges()

      expect(summaryFn).toHaveBeenCalledTimes(3)
    }))
  })

  describe('isFetched', () => {
    it('is false while only initialData shows', () => {
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        initialData: 'seed',
        enabled: false,
      }))

      expect(result.data()).toBe('seed')
      expect(result.isFetched()).toBe(false)
      expect(result.isFetchedAfterMount()).toBe(false)
    })

    it('is false while placeholderData shows during the first fetch', () => {
      const { queryFn } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        placeholderData: 'placeholder',
      }))

      expect(result.isPlaceholderData()).toBe(true)
      expect(result.isFetched()).toBe(false)
      expect(result.isFetchedAfterMount()).toBe(false)
    })

    it('turns true once the first fetch lands', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      expect(result.isFetched()).toBe(false)

      resolve('fetched')

      expect(result.isFetched()).toBe(true)
    })

    it('stays true once initialData seeds a query whose fetch failed with no data', () => {
      client
        .query({
          queryKey: ['todo'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => undefined)

      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        initialData: 'seed',
        staleTime: Infinity,
      }))

      expect(result.data()).toBe('seed')
      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(false)
    })

    it('turns true once the first fetch fails, with no data', () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))

      expect(result.data()).toBeUndefined()
      expect(result.isFetched()).toBe(true)
    })

    it('stays false while a failed attempt waits for its retry, and turns true with the outcome', fakeAsync(() => {
      const { queryFn, inFlight, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: 1,
        retryDelay: 100,
      }))

      fail(new Error('down'))

      expect(result.failureCount()).toBe(1)
      expect(result.isFetched()).toBe(false)

      tick(100)

      expect(inFlight()).toBe(1)
      expect(result.isFetched()).toBe(false)

      fail(new Error('down again'))

      expect(result.isError()).toBe(true)
      expect(result.isFetched()).toBe(true)
    }))

    it('stays false when the first fetch is cancelled', () => {
      const { queryFn } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      client.cancelQueries({ queryKey: ['todo'] })

      expect(result.isFetching()).toBe(false)
      expect(result.isFetched()).toBe(false)
    })

    it('is true for data setQueryData wrote, as for fetched data', () => {
      client.setQueryData(['todo'], 'written')

      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        staleTime: Infinity,
      }))

      expect(result.data()).toBe('written')
      expect(result.isFetched()).toBe(true)
      // Written before the component started showing the query.
      expect(result.isFetchedAfterMount()).toBe(false)
    })

    it('turns true once a response of undefined fails the fetch', () => {
      const { result } = mount(() => ({
        queryKey: ['todo', 3],
        // A lookup that finds nothing.
        queryFn: () => of([1, 2].find((id) => id === 3)),
        retry: 2,
      }))

      expect(result.isError()).toBe(true)
      expect(result.isFetched()).toBe(true)
    })

    it('stays true while a query that failed with no data is fetched again', () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))
      result.refetch()

      expect(result.isPending()).toBe(true)
      expect(result.isFetching()).toBe(true)
      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(true)
    })
  })

  describe('isFetchedAfterMount', () => {
    // The flag is read only after mount() ran change detection, so the
    // component's own fetch has started by then, and with `of()` landed.
    it('is true right away when the response comes back at once', () => {
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
      }))

      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('turns true once a promise response lands', fakeAsync(() => {
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => Promise.resolve('fetched'),
      }))

      expect(result.isFetchedAfterMount()).toBe(false)

      flushMicrotasks()

      expect(result.isFetchedAfterMount()).toBe(true)
    }))

    it('is false while the component shows data another one fetched, and true once its own fetch lands', () => {
      const { queryFn, inFlight, resolve } = requests<string>()
      const first = mount(() => ({ queryKey: ['todo'], queryFn }))

      resolve('v1')

      // The cached data is stale at the default staleTime, so the second
      // component refetches it as it starts.
      const second = mount(() => ({ queryKey: ['todo'], queryFn }))

      expect(inFlight()).toBe(1)
      expect(second.result.data()).toBe('v1')
      expect(second.result.isFetched()).toBe(true)
      expect(second.result.isFetchedAfterMount()).toBe(false)
      expect(first.result.isFetchedAfterMount()).toBe(true)

      resolve('v2')

      expect(second.result.isFetchedAfterMount()).toBe(true)
      expect(first.result.isFetchedAfterMount()).toBe(true)
    })

    // A failed fetch counts too: an edit form starts from the data cached
    // before, rather than waiting for good.
    it('turns true once its own fetch fails on data cached before the component started', () => {
      client.setQueryData(['todo'], 'cached')

      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      expect(result.isFetchedAfterMount()).toBe(false)

      fail(new Error('down'))

      expect(result.data()).toBe('cached')
      expect(result.isRefetchError()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('stays false while the cached data is fresh, until something else fetches the query', () => {
      void client.query({
        queryKey: ['todo'],
        queryFn: () => of('prefetched'),
      })

      const { queryFn, inFlight, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        staleTime: Infinity,
      }))

      expect(inFlight()).toBe(0)
      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(false)

      void client.invalidateQueries({ queryKey: ['todo'] })

      expect(inFlight()).toBe(1)
      expect(result.isFetchedAfterMount()).toBe(false)

      resolve('refetched')

      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('turns true when a fetch already in flight as the component started lands', () => {
      const prefetch = requests<string>()

      void client.query({ queryKey: ['todo'], queryFn: prefetch.queryFn })

      const { queryFn } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      // The component joins the prefetch rather than sending its own.
      expect(queryFn).not.toHaveBeenCalled()
      expect(result.isFetchedAfterMount()).toBe(false)

      prefetch.resolve('prefetched')

      expect(result.data()).toBe('prefetched')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('is false while initialData seeds a query whose prefetch is in flight, and true once the prefetch lands', () => {
      const prefetch = requests<string>()

      void client.query({ queryKey: ['todo'], queryFn: prefetch.queryFn })

      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        initialData: 'seed',
      }))

      expect(result.data()).toBe('seed')
      expect(result.isFetched()).toBe(false)
      expect(result.isFetchedAfterMount()).toBe(false)

      prefetch.resolve('prefetched')

      expect(result.data()).toBe('prefetched')
      expect(result.isFetched()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('stays true through a background refetch, and when it fails', () => {
      const { queryFn, inFlight, resolve, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      resolve('v1')

      expect(result.isFetchedAfterMount()).toBe(true)

      void client.invalidateQueries({ queryKey: ['todo'] })

      expect(inFlight()).toBe(1)
      expect(result.isFetchedAfterMount()).toBe(true)

      fail(new Error('down'))

      expect(result.isError()).toBe(true)
      expect(result.data()).toBe('v1')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('is true once setQueryData writes during the first fetch, as a fetch landing is', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      client.setQueryData(['todo'], 'pushed')

      expect(result.data()).toBe('pushed')
      expect(result.isFetchedAfterMount()).toBe(true)

      resolve('fetched')

      expect(result.data()).toBe('fetched')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('starts over on a key change, and again on the way back', () => {
      void client.query({
        queryKey: ['todo', 2],
        queryFn: () => of('cached 2'),
      })

      const { queryFn, inFlight, resolve } = requests<string>()
      const { fixture, result, value } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('todo 1')

      expect(result.isFetchedAfterMount()).toBe(true)

      // The new key's cached data is stale, so its refetch goes out.
      value.set(2)
      fixture.detectChanges()

      expect(inFlight()).toBe(1)
      expect(result.data()).toBe('cached 2')
      expect(result.isFetchedAfterMount()).toBe(false)

      resolve('todo 2')

      expect(result.isFetchedAfterMount()).toBe(true)

      value.set(1)
      fixture.detectChanges()

      expect(inFlight()).toBe(1)
      expect(result.data()).toBe('todo 1')
      expect(result.isFetchedAfterMount()).toBe(false)

      resolve('todo 1 again')

      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('is true once refetch() brings back a key that removeQueries dropped', () => {
      let calls = 0
      const { fixture, result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of(++calls),
        staleTime: Infinity,
      }))

      expect(result.isFetchedAfterMount()).toBe(true)

      client.removeQueries({ queryKey: ['todo'] })
      fixture.detectChanges()
      // The response comes back at once, before the component moves to the
      // new entry the refetch made: until it does, it shows the dropped one.
      void result.refetch()

      expect(result.data()).toBe(1)
      expect(result.isFetchedAfterMount()).toBe(false)

      fixture.detectChanges()

      expect(client.getQueryData(['todo'])).toBe(2)
      expect(result.data()).toBe(2)
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('starts over when the key comes back after removeQueries() or clear(), whatever brings it back', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        staleTime: Infinity,
      }))

      resolve('fetched')
      // The write that brings the key back comes before the component moves
      // to the new entry.
      client.removeQueries({ queryKey: ['todo'] })
      client.setQueryData(['todo'], 'written')
      fixture.detectChanges()

      expect(result.data()).toBe('written')
      expect(result.isFetchedAfterMount()).toBe(false)

      void client.invalidateQueries({ queryKey: ['todo'] })
      resolve('refetched')

      expect(result.isFetchedAfterMount()).toBe(true)

      client.clear()
      void result.refetch()
      fixture.detectChanges()

      expect(result.isFetching()).toBe(true)
      expect(result.isFetchedAfterMount()).toBe(false)

      resolve('fetched again')

      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('is false while the old key still shows after refetch() fetched the next one', () => {
      // Read by the options as it is, not through an input: the key changes
      // with no change detection in between.
      const id = signal(1)
      const { fixture, result } = mount(() => ({
        queryKey: ['todo', id()],
        queryFn: () => of(`todo ${id()}`),
      }))

      expect(result.isFetchedAfterMount()).toBe(true)

      // refetch() fetches the next key's query before the effects move the
      // component there; until they do, it shows the old key's data, which
      // that fetch didn't bring.
      id.set(2)
      void result.refetch()

      expect(result.data()).toBe('todo 1')
      expect(result.isFetchedAfterMount()).toBe(false)

      fixture.detectChanges()

      expect(result.data()).toBe('todo 2')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('goes on from where it was when the key comes back before the effects moved to the next one', () => {
      // Read by the options as it is, not through an input: the key changes
      // with no change detection in between.
      const id = signal(1)
      let calls = 0
      const { fixture, result } = mount(() => ({
        queryKey: ['todo', id()],
        queryFn: () => of(`todo ${id()} #${++calls}`),
      }))

      expect(result.isFetchedAfterMount()).toBe(true)

      // refetch() fetches the next key's query before the effects move the
      // component there; the key comes back before they do.
      id.set(2)
      void result.refetch()
      id.set(1)
      fixture.detectChanges()

      expect(calls).toBe(2)
      expect(result.data()).toBe('todo 1 #1')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it('is true once a poll brings back a key that removeQueries dropped', fakeAsync(() => {
      let calls = 0
      const { fixture, result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of(++calls),
        staleTime: Infinity,
        refetchInterval: 100,
      }))

      client.removeQueries({ queryKey: ['todo'] })
      // The poll's response comes back at once, before the component moves
      // to the new entry the poll made.
      tick(100)
      fixture.detectChanges()

      expect(calls).toBe(2)
      expect(result.data()).toBe(2)
      expect(result.isFetchedAfterMount()).toBe(true)

      fixture.destroy()
    }))

    it('counts a fetch that lands after the first read, before the effects run', () => {
      const result = injectQuery(
        () => ({
          queryKey: ['todo'],
          queryFn: () => of('own'),
          staleTime: 60_000,
        }),
        { injector: TestBed.inject(Injector) },
      )

      // The first read starts showing the query; no effect has run yet.
      expect(result.data()).toBeUndefined()

      void client.query({ queryKey: ['todo'], queryFn: () => of('prefetched') })
      TestBed.tick()

      expect(result.data()).toBe('prefetched')
      expect(result.isFetchedAfterMount()).toBe(true)
    })

    it("doesn't count a fetch that lands before the first read", () => {
      const result = injectQuery(
        () => ({
          queryKey: ['todo'],
          queryFn: () => of('own'),
          staleTime: 60_000,
        }),
        { injector: TestBed.inject(Injector) },
      )

      void client.query({ queryKey: ['todo'], queryFn: () => of('prefetched') })

      // No effect has run yet: this read starts showing the query, with the
      // prefetched data already in.
      expect(result.data()).toBe('prefetched')
      expect(result.isFetchedAfterMount()).toBe(false)
    })

    it('counts a response that comes back at once for the component that asked for it, not for the ones that start after it', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of('fetched'))
      // The first component's response is in before the others start, and
      // stays fresh, so they don't fetch it again.
      const { results } = mountMany(3, () => ({
        queryKey: ['todo'],
        queryFn,
        staleTime: 60_000,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(results.map((result) => result.isFetchedAfterMount())).toEqual([
        true,
        false,
        false,
      ])
    })
  })

  // Each spec puts the query in one state and compares, at once, every
  // signal that tells the states apart without combining others by hand.
  describe('the signals that tell its states apart', () => {
    function signals(result: QueryResult<unknown, unknown>) {
      return {
        fetchStatus: result.fetchStatus(),
        isRefetching: result.isRefetching(),
        isLoadingError: result.isLoadingError(),
        isRefetchError: result.isRefetchError(),
        isEnabled: result.isEnabled(),
        errorUpdatedAt: result.errorUpdatedAt(),
        errorUpdateCount: result.errorUpdateCount(),
      }
    }

    // What they read for an enabled query that has never failed, with
    // nothing in flight.
    const idle: ReturnType<typeof signals> = {
      fetchStatus: 'idle',
      isRefetching: false,
      isLoadingError: false,
      isRefetchError: false,
      isEnabled: true,
      errorUpdatedAt: 0,
      errorUpdateCount: 0,
    }

    it('read a first load as fetching, not as a refetch', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      expect(signals(result)).toEqual({ ...idle, fetchStatus: 'fetching' })

      resolve('fetched')

      expect(signals(result)).toEqual(idle)
    })

    it('read a background refetch as one, while the data from before shows', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todo'], queryFn }))

      resolve('first')
      void result.refetch()

      expect(result.data()).toBe('first')
      expect(result.isLoading()).toBeFalse()
      expect(signals(result)).toEqual({
        ...idle,
        fetchStatus: 'fetching',
        isRefetching: true,
      })

      resolve('second')

      expect(signals(result)).toEqual(idle)
    })

    it('read a failed first load as a load error, with the time it failed', fakeAsync(() => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      tick(100)

      const failedAt = Date.now()

      fail(new Error('down'))

      expect(result.data()).toBeUndefined()
      expect(signals(result)).toEqual({
        ...idle,
        isLoadingError: true,
        errorUpdatedAt: failedAt,
        errorUpdateCount: 1,
      })
    }))

    it('read a failed refetch as a refetch error, with the data from before', fakeAsync(() => {
      const { queryFn, resolve, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      resolve('first')
      tick(100)
      void result.refetch()

      const failedAt = Date.now()

      fail(new Error('down'))

      expect(result.data()).toBe('first')
      expect(signals(result)).toEqual({
        ...idle,
        isRefetchError: true,
        errorUpdatedAt: failedAt,
        errorUpdateCount: 1,
      })
    }))

    it('read a disabled query as not enabled, pending with nothing in flight', () => {
      const { queryFn } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        enabled: false,
      }))

      expect(queryFn).not.toHaveBeenCalled()
      expect(result.isPending()).toBeTrue()
      expect(signals(result)).toEqual({ ...idle, isEnabled: false })
    })

    // A placeholder counts as data: the result isn't pending while it shows.
    it('read a load that shows placeholderData as a refetch', () => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        placeholderData: 'placeholder',
      }))

      expect(result.isPlaceholderData()).toBeTrue()
      expect(result.isLoading()).toBeFalse()
      expect(signals(result)).toEqual({
        ...idle,
        fetchStatus: 'fetching',
        isRefetching: true,
      })

      resolve('fetched')

      expect(signals(result)).toEqual(idle)
    })
  })

  describe('isLoadingError', () => {
    it('is false while a query that failed with no data is tried again, which reads like a first load', () => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))
      void result.refetch()

      expect(result.isLoading()).toBeTrue()
      expect(result.isRefetching()).toBeFalse()
      expect(result.isLoadingError()).toBeFalse()

      fail(new Error('down again'))

      expect(result.isLoadingError()).toBeTrue()
    })
  })

  describe('isRefetchError', () => {
    it('stays true while the query is fetched again, until that fetch lands', () => {
      const { queryFn, resolve, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      resolve('first')
      void result.refetch()
      fail(new Error('down'))
      void result.refetch()

      expect(result.isRefetching()).toBeTrue()
      expect(result.isRefetchError()).toBeTrue()

      resolve('second')

      expect(result.isRefetchError()).toBeFalse()
    })
  })

  describe('isEnabled', () => {
    it('follows the enabled option as it changes', () => {
      const { queryFn } = requests<string>()
      const { fixture, result, value } = mount(
        (enabled) => ({ queryKey: ['todo'], queryFn, enabled: enabled() }),
        false,
      )

      expect(result.isEnabled()).toBeFalse()
      expect(result.fetchStatus()).toBe('idle')

      value.set(true)
      fixture.detectChanges()

      expect(result.isEnabled()).toBeTrue()
      expect(result.fetchStatus()).toBe('fetching')
    })

    it("goes by the component's own options, while the fetch it shows is the query's", () => {
      const { queryFn } = requests<string>()
      const shown = mount(() => ({ queryKey: ['todo'], queryFn }))
      const disabled = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        enabled: false,
      }))

      expect(shown.result.isEnabled()).toBeTrue()
      expect(disabled.result.isEnabled()).toBeFalse()
      // The other component fetches the query.
      expect(disabled.result.fetchStatus()).toBe('fetching')
    })
  })

  describe('errorUpdatedAt and errorUpdateCount', () => {
    it('move once a fetch gives up after its retries, not at each failed attempt', fakeAsync(() => {
      const { queryFn, inFlight, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: 1,
        retryDelay: 100,
      }))

      fail(new Error('down'))

      expect(result.failureCount()).toBe(1)
      expect(result.errorUpdatedAt()).toBe(0)
      expect(result.errorUpdateCount()).toBe(0)

      tick(100)

      // The retry is in flight.
      expect(inFlight()).toBe(1)
      expect(result.errorUpdateCount()).toBe(0)

      const failedAt = Date.now()

      fail(new Error('down again'))

      expect(result.isError()).toBeTrue()
      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(1)
    }))

    it('count each failed fetch, and keep the time and the count through a fetch that succeeds', fakeAsync(() => {
      const { queryFn, resolve, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))
      tick(100)
      void result.refetch()

      const failedAt = Date.now()

      fail(new Error('down again'))

      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(2)

      tick(100)
      void result.refetch()
      resolve('fetched')

      expect(result.error()).toBeNull()
      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(2)
    }))

    it('leave the time and the count as they are when a fetch is cancelled, or data is written by hand', fakeAsync(() => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn,
        retry: false,
      }))
      const failedAt = Date.now()

      fail(new Error('down'))
      tick(100)
      void result.refetch()
      void client.cancelQueries({ queryKey: ['todo'] })

      expect(result.isFetching()).toBeFalse()
      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(1)

      client.setQueryData(['todo'], 'written')

      expect(result.data()).toBe('written')
      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(1)
    }))

    it('keep the time and the count when initialData seeds a query whose fetch failed', fakeAsync(() => {
      tick(100)

      const failedAt = Date.now()

      client
        .query({
          queryKey: ['todo'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => undefined)
      tick(100)

      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        initialData: 'seed',
        staleTime: Infinity,
      }))

      expect(result.data()).toBe('seed')
      expect(result.isLoadingError()).toBe(false)
      expect(result.errorUpdateCount()).toBe(1)
      expect(result.errorUpdatedAt()).toBe(failedAt)
    }))

    it('count a failed fetch whoever made it, such as the client', fakeAsync(() => {
      const { result } = mount(() => ({
        queryKey: ['todo'],
        queryFn: () => of('fetched'),
        enabled: false,
      }))

      tick(100)

      const failedAt = Date.now()

      client
        .query({
          queryKey: ['todo'],
          queryFn: () => throwError(() => new Error('down')),
        })
        .catch(() => undefined)

      expect(result.isLoadingError()).toBeTrue()
      expect(result.errorUpdatedAt()).toBe(failedAt)
      expect(result.errorUpdateCount()).toBe(1)
    }))
  })

  describe('refetchInterval (polling)', () => {
    it('refetches on the interval and stops on destroy', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
      const { fixture } = mount(() => ({
        queryKey: ['p'],
        queryFn,
        refetchInterval: 100,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1) // initial fetch

      tick(100)
      expect(queryFn).toHaveBeenCalledTimes(2)

      tick(100)
      expect(queryFn).toHaveBeenCalledTimes(3)

      fixture.destroy()
      tick(300)
      expect(queryFn).toHaveBeenCalledTimes(3) // interval cleared
      flush()
    }))

    it('stops polling when the interval function returns false', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      mount(() => ({
        queryKey: ['pf'],
        queryFn,
        // Once the query has data, stop polling.
        refetchInterval: ({ state }) =>
          state.status === 'success' ? false : 100,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      tick(500)
      expect(queryFn).toHaveBeenCalledTimes(1)
      flush()
    }))

    it('hands the interval function the query: its key and its hash, the state that getQueryState() reads, and the meta of its latest fetch', fakeAsync(() => {
      void client.query({
        queryKey: ['p'],
        queryFn: () => of(0),
        meta: { source: 'prefetch' },
      })

      const same: boolean[] = []
      const refetchInterval = jasmine
        .createSpy('refetchInterval')
        .and.callFake(({ state }: QuerySnapshot) => {
          same.push(state === client.getQueryState(['p']))

          return false
        })
      const { fixture, result } = mount(() => ({
        queryKey: ['p'],
        queryFn: () => of(1),
        // Fresh, so the start doesn't fetch: the prefetch is the latest.
        staleTime: Infinity,
        meta: { source: 'component' },
        refetchInterval,
      }))

      expect(refetchInterval).toHaveBeenCalledWith({
        queryKey: ['p'],
        queryHash: '["p"]',
        state: client.getQueryState(['p']),
        meta: { source: 'prefetch' },
      })

      void result.refetch()
      fixture.detectChanges()

      expect(refetchInterval).toHaveBeenCalledWith({
        queryKey: ['p'],
        queryHash: '["p"]',
        state: client.getQueryState(['p']),
        meta: { source: 'component' },
      })
      expect(same.every(Boolean)).toBeTrue()

      fixture.destroy()
    }))

    it('resolves the interval function against the entry that brings a removed key back', fakeAsync(() => {
      cache(['p'])

      const queryFn = answers()
      const { fixture } = mount(() => ({
        queryKey: ['p'],
        queryFn,
        staleTime: Infinity,
        // Polls only while the data is the written one.
        refetchInterval: ({ state }) =>
          state.data === 'written' ? 100 : false,
      }))

      elapse(200, fixture)

      expect(queryFn).not.toHaveBeenCalled()

      // The query goes, and a write brings the key back while the options
      // stay as they are: the component moves to the new entry.
      client.removeQueries({ queryKey: ['p'] })
      client.setQueryData(['p'], 'written')
      fixture.detectChanges()
      elapse(100, fixture)

      expect(queryFn).toHaveBeenCalledTimes(1)

      fixture.destroy()
    }))

    it('stops polling once a poll fails, when the interval function reads fetchFailureCount', fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { fixture } = mount(() => ({
        queryKey: ['p'],
        queryFn,
        retry: false,
        // Poll until a fetch fails.
        refetchInterval: ({ state }) =>
          state.fetchFailureCount > 0 ? false : 100,
      }))

      resolve('first')
      elapse(100, fixture)

      expect(queryFn).toHaveBeenCalledTimes(2)

      fail(new Error('down'))
      elapse(500, fixture)

      expect(queryFn).toHaveBeenCalledTimes(2)

      fixture.destroy()
    }))

    it("retries a poll that fails as the component's retry says", fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['p'],
        queryFn,
        refetchInterval: 1000,
        retry: 1,
        retryDelay: 10,
      }))

      resolve('v1')
      tick(1000)

      expect(queryFn).toHaveBeenCalledTimes(2)

      fail(new Error('blip'))
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(3)

      resolve('v2')

      expect(result.data()).toBe('v2')

      fixture.destroy()
      flush()
    }))

    // Before it fetches, a poll seeds initialData into a query that has no
    // data yet, such as one whose fetch failed. So an initialData function
    // that throws, throws during the poll.
    it('keeps its schedule when initialData throws during a poll', fakeAsync(() => {
      spyOn(TestBed.inject(ErrorHandler), 'handleError')

      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(throwError(() => new Error('offline')))
      let corrupt = false
      const { fixture } = mount(() => ({
        queryKey: ['status'],
        queryFn,
        retry: false,
        refetchInterval: 100,
        // Seeds nothing, and throws once, like a parse of corrupt stored data.
        initialData: (): string | undefined => {
          if (!corrupt) return undefined

          corrupt = false
          throw new SyntaxError('Unexpected token')
        },
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      corrupt = true

      // The next poll fetches nothing, and the one after it comes on time.
      expect(() => tick(100)).not.toThrow()
      expect(queryFn).toHaveBeenCalledTimes(1)

      tick(100)

      expect(queryFn).toHaveBeenCalledTimes(2)

      fixture.destroy()
      flush()
    }))

    it("hands what initialData throws during a poll to the app's ErrorHandler, outside Angular's zone", fakeAsync(() => {
      const error = new SyntaxError('Unexpected token')
      const inZone: boolean[] = []
      const handleError = spyOn(
        TestBed.inject(ErrorHandler),
        'handleError',
      ).and.callFake(() => inZone.push(NgZone.isInAngularZone()))
      let corrupt = false
      const { fixture } = mount(() => ({
        queryKey: ['status'],
        queryFn: () => throwError(() => new Error('offline')),
        retry: false,
        refetchInterval: 100,
        initialData: (): string | undefined => {
          if (corrupt) throw error

          return undefined
        },
      }))

      corrupt = true

      expect(() => tick(100)).not.toThrow()
      expect(handleError).toHaveBeenCalledOnceWith(error)
      expect(inZone).toEqual([false])

      fixture.destroy()
      flush()
    }))

    // The timer restarts when the observed query, enabled or the interval
    // changes, not whenever the options re-evaluate.
    describe('timer restarts', () => {
      it('keeps polling while a value the options read changes', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of([]))
        // Only the status is part of the key, but the options read the whole
        // filter, which a search box changes on every keystroke.
        const { fixture, value } = mount(
          (filter) => ({
            queryKey: ['orders', filter().status],
            queryFn,
            refetchInterval: 100,
          }),
          { status: 'open', search: '' },
        )

        // A keystroke every 50 ms, twice per interval.
        for (const search of ['a', 'ab', 'abc', 'abcd', 'abcde']) {
          tick(50)
          value.update((filter) => ({ ...filter, search }))
          fixture.detectChanges()
        }

        // 250 ms in: the fetch on mount, then polls at 100 and 200.
        expect(queryFn).toHaveBeenCalledTimes(3)

        fixture.destroy()
      }))

      it('restarts the timer when the interval changes', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture, value } = mount(
          (interval) => ({
            queryKey: ['todos'],
            queryFn,
            refetchInterval: interval(),
          }),
          100,
        )

        tick(50)
        value.set(300)
        fixture.detectChanges()

        // The old 100 ms timer would have fired by now.
        tick(250)
        expect(queryFn).toHaveBeenCalledTimes(1)

        // 300 ms after the change.
        tick(50)
        expect(queryFn).toHaveBeenCalledTimes(2)

        fixture.destroy()
      }))

      it('stops polling while disabled and restarts the timer once enabled', fakeAsync(() => {
        const enabled = signal(true)
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
          // Fresh data: enabling the query doesn't fetch, only polling does.
          staleTime: Infinity,
          enabled: enabled(),
        }))

        tick(50)
        enabled.set(false)
        fixture.detectChanges()
        tick(200)
        expect(queryFn).toHaveBeenCalledTimes(1)

        enabled.set(true)
        fixture.detectChanges()

        // The timer from before disabling would fire here.
        tick(50)
        expect(queryFn).toHaveBeenCalledTimes(1)

        // 100 ms after enabling.
        tick(50)
        expect(queryFn).toHaveBeenCalledTimes(2)

        fixture.destroy()
      }))

      it('restarts the timer for the new key and stops polling the old one', fakeAsync(() => {
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake((id: number) => of(id))
        const { fixture, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn: () => queryFn(id()),
            refetchInterval: 100,
          }),
          1,
        )

        tick(50)
        value.set(2)
        fixture.detectChanges()

        // Todo 2 is fetched on the switch, and nothing is polled at 100.
        tick(50)
        expect(queryFn.calls.allArgs()).toEqual([[1], [2]])

        // 100 ms after the switch: todo 2 is polled, todo 1 isn't.
        tick(50)
        expect(queryFn.calls.allArgs()).toEqual([[1], [2], [2]])

        fixture.destroy()
      }))

      it('stops polling once the interval function turns false', fakeAsync(() => {
        let version = 0
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() => of(++version))
        const { fixture } = mount<number>(() => ({
          queryKey: ['job'],
          queryFn,
          // Poll until the job reports done, in its third response.
          refetchInterval: ({ state }) =>
            (state.data ?? 0) >= 3 ? false : 100,
        }))

        elapse(500, fixture)

        expect(queryFn).toHaveBeenCalledTimes(3)

        fixture.destroy()
      }))

      it('resumes polling once the interval function returns a number again', fakeAsync(() => {
        let status = 'done'
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() => of({ status }))
        const { fixture, result } = mount<{ status: string }>(() => ({
          queryKey: ['job'],
          queryFn,
          // Poll while the job runs.
          refetchInterval: ({ state }) =>
            state.data?.status === 'running' ? 100 : false,
        }))

        // Done on mount: nothing to poll.
        elapse(200, fixture)
        expect(queryFn).toHaveBeenCalledTimes(1)

        // A refetch finds the job running again.
        status = 'running'
        result.refetch()
        fixture.detectChanges()

        // Polled 100 and 200 ms after the refetch.
        tick(200)
        expect(queryFn).toHaveBeenCalledTimes(4)

        fixture.destroy()
      }))

      it('tracks the signals the interval function reads', fakeAsync(() => {
        const paused = signal(false)
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: () => (paused() ? false : 100),
        }))

        tick(50)
        paused.set(true)
        fixture.detectChanges()

        // Paused before the first poll was due.
        tick(200)
        expect(queryFn).toHaveBeenCalledTimes(1)

        paused.set(false)
        fixture.detectChanges()

        // 100 ms after resuming.
        tick(100)
        expect(queryFn).toHaveBeenCalledTimes(2)

        fixture.destroy()
      }))
    })

    // Each poll comes refetchInterval ms after the query's last update, as in
    // TanStack, which restarts the timer on every update. So a fetch made for
    // any reason (refetch(), an invalidation, another observer's poll) pushes
    // the next poll back.
    describe('cadence', () => {
      it('counts each poll from the last response', fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(400, fixture)

        // Requests take 30 ms; each poll goes 100 ms after the response.
        expect(starts).toEqual([0, 130, 260, 390])

        fixture.destroy()
      }))

      it('counts each poll from the last response with an interval function', fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount<number>(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: () => 100,
        }))

        elapse(400, fixture)

        expect(starts).toEqual([0, 130, 260, 390])

        fixture.destroy()
      }))

      it('counts the next poll from a refetch in between', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        }))

        tick(60)
        result.refetch()
        expect(queryFn).toHaveBeenCalledTimes(2)

        // The data is 40 ms old: no poll at 100.
        tick(40)
        expect(queryFn).toHaveBeenCalledTimes(2)

        // 100 ms after the refetch.
        tick(60)
        expect(queryFn).toHaveBeenCalledTimes(3)

        fixture.destroy()
      }))

      it('counts the next poll from an invalidation in between', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        }))

        tick(60)
        client.invalidateQueries({ queryKey: ['todos'] })
        expect(queryFn).toHaveBeenCalledTimes(2)

        // The data is 40 ms old: no poll at 100.
        tick(40)
        expect(queryFn).toHaveBeenCalledTimes(2)

        // 100 ms after the refetch.
        tick(60)
        expect(queryFn).toHaveBeenCalledTimes(3)

        fixture.destroy()
      }))

      it('counts the next poll from a cache write in between', fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        }))

        tick(60)
        client.setQueryData(['todos'], 2)

        // The data is 40 ms old: no poll at 100.
        tick(40)
        expect(queryFn).toHaveBeenCalledTimes(1)

        // 100 ms after the write.
        tick(60)
        expect(queryFn).toHaveBeenCalledTimes(2)

        fixture.destroy()
      }))

      it('makes one request per interval for all observers of a key', fakeAsync(() => {
        // Two components polling the same key, the second one shown 50 ms
        // later: their timers are out of step.
        const { queryFn, starts } = timed(20)
        const options = (): QueryOptions<number> => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        })
        const first = mount(options)

        elapse(50, first.fixture)

        const second = mount(options)

        elapse(400, first.fixture, second.fixture)

        // Each fetches on mount (staleTime 0). Then one poll 100 ms after
        // each response, whichever timer comes due first.
        expect(starts).toEqual([0, 50, 170, 290, 410])

        first.fixture.destroy()
        second.fixture.destroy()
      }))

      it("polls at the shortest interval among a key's observers, then at the next one once that observer is gone", fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const options = (interval: Signal<number>): QueryOptions<number> => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: interval(),
        })
        // Two components on one key, asking for different intervals.
        const fast = mount(options, 100)
        const slow = mount(options, 300)

        elapse(1000, fast.fixture, slow.fixture)

        // The 100 ms one sets the pace: the 300 ms one adds no requests.
        expect(starts).toEqual([0, 130, 260, 390, 520, 650, 780, 910])

        fast.fixture.destroy()
        elapse(1500, slow.fixture)

        // 300 ms after the last response (at 940), then every 330 ms.
        expect(starts.slice(8)).toEqual([1240, 1570, 1900, 2230])

        slow.fixture.destroy()
      }))

      it('joins a request still in flight instead of sending another', fakeAsync(() => {
        // The request hangs: polls that come due meanwhile mustn't pile up.
        const { queryFn, inFlight, cancelled } = requests<number>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(350, fixture)

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)

        fixture.destroy()
      }))

      it('keeps its schedule while requests fail', fakeAsync(() => {
        // Only new data pushes the next poll back: a request that fails
        // doesn't (TanStack counts from the failure).
        const start = Date.now()
        const starts: number[] = []
        const queryFn = jasmine.createSpy('queryFn').and.callFake(() => {
          starts.push(Date.now() - start)

          return timer(30).pipe(
            map(() => {
              throw new Error('down')
            }),
          )
        })
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
          retry: false,
        }))

        elapse(300, fixture)

        expect(starts).toEqual([0, 100, 200, 300])

        fixture.destroy()
      }))
    })

    // A change reaches the effects only with change detection, which a
    // zoneless app runs a moment after the signal write, so a poll can come
    // due in between. It has to go by the live options.
    describe('before change detection', () => {
      it("does not store the next key's data under the previous one", fakeAsync(() => {
        // The key reads a plain signal: an input only changes with change
        // detection, and this has to happen before it.
        const id = signal(1)
        const { fixture } = mount(() => ({
          queryKey: ['item', id()],
          queryFn: () => of(`v${id()}`),
          refetchInterval: 100,
        }))

        // The key has moved on, but change detection hasn't switched the
        // observer to it yet: queryFn already fetches item 2.
        id.set(2)
        tick(100)

        expect(client.getQueryData(['item', 1])).toBe('v1')

        fixture.destroy()
      }))

      it('does not poll once disabled', fakeAsync(() => {
        const enabled = signal(true)
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchInterval: 100,
          enabled: enabled(),
        }))

        enabled.set(false)
        tick(100)

        expect(queryFn).toHaveBeenCalledTimes(1)

        fixture.destroy()
      }))
    })

    it('does not poll without an interval, or with one no timer can hold', async () => {
      // false, 0 and no interval mean no polling. A browser runs a timer with
      // any of the other delays at once, over and over; TanStack skips
      // Infinity and negative intervals too. fakeAsync doesn't mimic the
      // browser here, hence real timers.
      const intervals: Array<number | false | undefined> = [
        false,
        0,
        undefined,
        Infinity,
        -1,
        2 ** 31,
      ]
      const fetched: typeof intervals = []
      const fixtures = intervals.map(
        (interval) =>
          mount(() => ({
            queryKey: ['todos', String(interval)],
            queryFn: () => {
              fetched.push(interval)

              return of(1)
            },
            refetchInterval: interval,
          })).fixture,
      )

      await new Promise((resolve) => setTimeout(resolve, 50))
      fixtures.forEach((fixture) => fixture.destroy())

      // Each fetched once, on mount.
      expect(fetched).toEqual(intervals)
    })

    // Nobody sees a hidden page, so its polls wait, unless the query asks to
    // keep polling there. The timer keeps its schedule meanwhile: coming back
    // refetches stale data at once, and otherwise the poll due next goes out.
    describe('in a hidden tab', () => {
      it("doesn't poll while the page is hidden", fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(400, fixture)

        // Fetched on mount only.
        expect(starts).toEqual([0])

        fixture.destroy()
      }))

      it('refetches stale data as the page shows again, then polls an interval after that response', fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(350, fixture)
        setVisibility('visible')
        elapse(200, fixture)

        // Back at 400: the refetch on coming back, then a poll 100 ms after
        // its response at 430.
        expect(starts).toEqual([0, 400, 530])

        fixture.destroy()
      }))

      it('polls when the next poll is due once the page shows again, without refetching on coming back', fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
          refetchOnWindowFocus: false,
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(350, fixture)
        setVisibility('visible')
        elapse(150, fixture)

        // Back at 400. The polls due at 130, 230 and 330 were skipped, not
        // made up for at once, and the one due at 430 goes out.
        expect(starts).toEqual([0, 430])

        fixture.destroy()
      }))

      it('keeps polling with refetchIntervalInBackground', fakeAsync(() => {
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
          refetchIntervalInBackground: true,
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(350, fixture)

        expect(starts).toEqual([0, 130, 260, 390])

        fixture.destroy()
      }))

      it('keeps polling with refetchIntervalInBackground set for the app', fakeAsync(() => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({
              queries: { refetchIntervalInBackground: true },
            }),
          ),
        )

        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(350, fixture)

        expect(starts).toEqual([0, 130, 260, 390])

        fixture.destroy()
      }))

      it('reads refetchIntervalInBackground when a poll comes due', fakeAsync(() => {
        const background = signal(false)
        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
          refetchIntervalInBackground: background(),
        }))

        elapse(50, fixture)
        setVisibility('hidden')
        elapse(250, fixture)
        background.set(true)
        elapse(100, fixture)

        // Turned on at 300: the poll due at 330 goes out, on the timer's
        // schedule, which the change didn't restart.
        expect(starts).toEqual([0, 330])

        fixture.destroy()
      }))

      it('polls in a page that is neither visible nor hidden', fakeAsync(() => {
        // jsdom, which many test setups run in, says 'prerender' unless it's
        // told to pretend to be visual.
        setVisibility('prerender' as DocumentVisibilityState)

        const { queryFn, starts } = timed(30)
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
        }))

        elapse(400, fixture)

        expect(starts).toEqual([0, 130, 260, 390])

        fixture.destroy()
      }))

      it('still loads a query that polls when it mounts in a hidden page, and refetches it on an invalidation', fakeAsync(() => {
        // Say a link opened in a background tab, and a push message
        // invalidating the data while the user is still elsewhere.
        setVisibility('hidden')

        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const { fixture, result } = mount(() => ({
          queryKey: ['prices'],
          queryFn,
          refetchInterval: 100,
        }))

        expect(result.data()).toBe(1)

        elapse(150, fixture)
        client.invalidateQueries({ queryKey: ['prices'] })
        elapse(150, fixture)

        // On mount and on the invalidation; no poll.
        expect(queryFn).toHaveBeenCalledTimes(2)

        fixture.destroy()
      }))
    })

    // The page shows one fetch: the browser polls once it takes over.
    describe('on the server', () => {
      beforeEach(() =>
        reprovide(provideQueryClient(), {
          provide: PLATFORM_ID,
          useValue: 'server',
        }),
      )

      it("doesn't poll, whatever the interval", fakeAsync(() => {
        const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))
        const intervals = [100, () => 100]
        const fixtures = intervals.map(
          (interval, index) =>
            mount(() => ({
              queryKey: ['prices', index],
              queryFn,
              refetchInterval: interval,
            })).fixture,
        )

        elapse(1_000, ...fixtures)

        // Each fetched once, on mount.
        expect(queryFn).toHaveBeenCalledTimes(intervals.length)

        fixtures.forEach((fixture) => fixture.destroy())
      }))

      it('leaves no polling timer that would hold up a server render', () => {
        const { fixture } = mount(() => ({
          queryKey: ['prices'],
          queryFn: () => of(1),
          refetchInterval: 100,
        }))

        // With zone.js, a server render writes out the page only once no
        // timer is pending.
        expect(TestBed.inject(NgZone).hasPendingMacrotasks).toBe(false)

        fixture.destroy()
      })
    })
  })

  describe('focus and reconnect', () => {
    afterEach(restoreVisibility)

    describe('refetchOnWindowFocus', () => {
      it('refetches stale data when the user comes back to the page', () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        // The data on screen stays while the refetch runs.
        expect(result.data()).toBe('v1')
        expect(result.isFetching()).toBe(true)

        resolve('v2')
        fixture.detectChanges()

        expect(result.data()).toBe('v2')
      })

      it("doesn't refetch when the user leaves the page", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        setVisibility('hidden')
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("doesn't refetch on the window's focus event", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        // It also fires when an alert or a file picker closes, or on coming
        // back from DevTools, with the user on the page all along.
        window.dispatchEvent(new Event('focus'))
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("doesn't refetch fresh data", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("refetches fresh data too with 'always'", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnWindowFocus: 'always',
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it("doesn't refetch with false", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnWindowFocus: false,
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('makes one request for all components showing the key', () => {
        const { queryFn, inFlight, cancelled, resolve } = requests<string>()
        const { fixture, results } = mountMany(3, () => ({
          queryKey: ['todos'],
          queryFn,
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)

        resolve('v2')
        fixture.detectChanges()

        expect(results.map((result) => result.data())).toEqual([
          'v2',
          'v2',
          'v2',
        ])
      })

      it('keeps a request in flight instead of sending another', () => {
        const { queryFn, inFlight, cancelled } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        // The first load is still in flight.
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)
      })

      it('refetches when any of the components showing the key wants it', () => {
        const { queryFn, resolve } = requests<string>()
        const first = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnWindowFocus: false,
        }))

        resolve('v1')
        first.fixture.detectChanges()

        const second = mount(() => ({ queryKey: ['todos'], queryFn }))

        // The refetch the second component started on mount.
        resolve('v2')
        second.fixture.detectChanges()

        leaveAndComeBack()
        second.fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(3)
      })

      it("doesn't refetch a disabled query", () => {
        const { queryFn } = requests<string>()

        client.setQueryData(['todos'], 'cached')

        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          enabled: false,
        }))

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()
      })

      it("doesn't refetch the query a component is leaving with the next key's queryFn", () => {
        // A signal, not an input: an input reaches the component only on
        // change detection, and this is the moment before it.
        const id = signal(1)
        const fetched: number[] = []
        const { fixture, result } = mount(() => ({
          queryKey: ['todo', id()],
          queryFn: () => {
            fetched.push(id())

            return of(`todo ${id()}`)
          },
        }))

        // The key changes, and the user comes back before change detection
        // moves the component to the new query.
        id.set(2)
        leaveAndComeBack()

        expect(fetched).toEqual([1])
        expect(client.getQueryData(['todo', 1])).toBe('todo 1')

        fixture.detectChanges()

        expect(fetched).toEqual([1, 2])
        expect(result.data()).toBe('todo 2')
      })

      it('refetches a query that failed', () => {
        let down = true
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() =>
            down ? throwError(() => new Error('down')) : of('v1'),
          )
        const { fixture, result } = mount<string>(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
        }))

        expect(result.isError()).toBe(true)

        down = false
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(result.data()).toBe('v1')
      })

      it("retries a refetch that fails as the component's retry says", fakeAsync(() => {
        const { queryFn, fail, resolve } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 1,
          retryDelay: 10,
        }))

        resolve('v1')
        leaveAndComeBack()
        fail(new Error('blip'))
        tick(10)

        expect(queryFn).toHaveBeenCalledTimes(3)

        resolve('v2')

        expect(result.data()).toBe('v2')
      }))

      it('takes the default from withDefaultOptions', () => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({ queries: { refetchOnWindowFocus: false } }),
          ),
        )

        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("lets a query's own option override the default", () => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({ queries: { refetchOnWindowFocus: false } }),
          ),
        )

        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnWindowFocus: true,
        }))

        resolve('v1')
        fixture.detectChanges()

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })
    })

    describe('refetchOnReconnect', () => {
      it('refetches stale data when the network comes back', () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
        }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(result.data()).toBe('v1')
        expect(result.isFetching()).toBe(true)

        resolve('v2')
        fixture.detectChanges()

        expect(result.data()).toBe('v2')
      })

      it("doesn't refetch when the network goes away", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        window.dispatchEvent(new Event('offline'))
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("doesn't refetch fresh data", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
        }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("refetches fresh data too with 'always'", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnReconnect: 'always',
        }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it("doesn't refetch with false", () => {
        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnReconnect: false,
        }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('makes one request for all components showing the key', () => {
        const { queryFn, inFlight, cancelled, resolve } = requests<string>()
        const { fixture, results } = mountMany(3, () => ({
          queryKey: ['todos'],
          queryFn,
        }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)

        resolve('v2')
        fixture.detectChanges()

        expect(results.map((result) => result.data())).toEqual([
          'v2',
          'v2',
          'v2',
        ])
      })

      it('keeps a request in flight instead of sending another', () => {
        const { queryFn, inFlight, cancelled } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        // The first load is still in flight.
        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)
      })

      it('refetches a query that failed while offline', () => {
        let offline = true
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() =>
            offline ? throwError(() => new Error('offline')) : of('v1'),
          )
        const { fixture, result } = mount<string>(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
        }))

        expect(result.isError()).toBe(true)

        offline = false
        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(result.data()).toBe('v1')
      })

      it('takes the default from withDefaultOptions', () => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({ queries: { refetchOnReconnect: false } }),
          ),
        )

        const { queryFn, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('makes one request when the user comes back and the network does at once', () => {
        const { queryFn, inFlight, cancelled, resolve } = requests<string>()
        const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

        resolve('v1')
        fixture.detectChanges()

        // As when a laptop wakes up.
        leaveAndComeBack()
        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)
      })
    })

    it('refetches nothing on the server, whatever the page or the network does', () => {
      reprovide(provideQueryClient(), {
        provide: PLATFORM_ID,
        useValue: 'server',
      })

      const { queryFn, resolve } = requests<string>()
      const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

      resolve('v1')
      fixture.detectChanges()

      leaveAndComeBack()
      goOfflineAndBack()
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    describe('as functions', () => {
      it('asks refetchOnWindowFocus with the query when the user comes back, and goes by a false answer', () => {
        const queryFn = answers()
        const refetchOnWindowFocus = jasmine
          .createSpy('refetchOnWindowFocus')
          .and.returnValue(false)
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          meta: { source: 'component' },
          refetchOnWindowFocus,
        }))

        leaveAndComeBack()
        fixture.detectChanges()

        expect(refetchOnWindowFocus).toHaveBeenCalledOnceWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'component' },
        })
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("goes by an 'always' answer, refetching fresh data", () => {
        const queryFn = answers()
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnWindowFocus: () => 'always',
        }))

        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      // A query that failed with no data shows its loading state while it's
      // tried again, so on every return the error would give way to it.
      it("keeps a failed query's error up when the user comes back, and refetches the query once it works again", () => {
        const { queryFn, fail, resolve } = requests<string>()
        const { fixture, result } = mount(() => ({
          queryKey: ['report'],
          queryFn,
          retry: false,
          refetchOnWindowFocus: ({ state }) => state.status !== 'error',
        }))

        fail(new Error('down'))
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.isError()).toBe(true)

        // The user retries.
        void result.refetch()
        resolve('v1')
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(3)
      })

      it('asks refetchOnReconnect with the query each time the network comes back, and goes by its answer', () => {
        const queryFn = answers()
        const refetchOnReconnect = jasmine
          .createSpy('refetchOnReconnect')
          .and.returnValues(false, 'always')
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          meta: { source: 'component' },
          refetchOnReconnect,
        }))

        goOfflineAndBack()
        fixture.detectChanges()

        expect(refetchOnReconnect).toHaveBeenCalledOnceWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'component' },
        })
        expect(queryFn).toHaveBeenCalledTimes(1)

        goOfflineAndBack()
        fixture.detectChanges()

        expect(refetchOnReconnect).toHaveBeenCalledTimes(2)
        expect(queryFn).toHaveBeenCalledTimes(2)
      })

      it('takes both from withDefaultOptions, and asks them for each query', () => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({
              queries: {
                refetchOnWindowFocus: ({ state }) => state.status !== 'error',
                refetchOnReconnect: ({ state }) => state.status !== 'error',
              },
            }),
          ),
        )

        const report = jasmine
          .createSpy('report')
          .and.returnValue(throwError(() => new Error('down')))
        const todos = answers()
        const { fixture } = mountHost(() => [
          injectQuery(() => ({
            queryKey: ['report'],
            queryFn: report,
            retry: false,
          })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn: todos })),
        ])

        leaveAndComeBack()
        goOfflineAndBack()
        fixture.detectChanges()

        // The report keeps its error up, and the list refetches each time.
        expect(report).toHaveBeenCalledTimes(1)
        expect(todos).toHaveBeenCalledTimes(3)
      })

      it("hands what a function throws to the app's ErrorHandler, outside Angular's zone, and still refetches the other queries", () => {
        // A component creates the client, as in an app, so the client listens
        // from inside Angular's zone.
        TestBed.resetTestingModule()
        TestBed.configureTestingModule({ providers: [provideQueryClient()] })

        const inZone: boolean[] = []
        const handleError = spyOn(
          TestBed.inject(ErrorHandler),
          'handleError',
        ).and.callFake(() => inZone.push(NgZone.isInAngularZone()))
        const error = new TypeError('broken')
        const throws = (): never => {
          throw error
        }
        const broken = answers()
        const todos = answers()
        const { fixture } = mountHost(() => [
          // The first query in the cache, so the client comes to it first.
          injectQuery(() => ({
            queryKey: ['broken'],
            queryFn: broken,
            refetchOnWindowFocus: throws,
            refetchOnReconnect: throws,
          })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn: todos })),
        ])

        leaveAndComeBack()
        goOfflineAndBack()
        fixture.detectChanges()

        expect(handleError.calls.allArgs()).toEqual([[error], [error]])
        expect(inZone).toEqual([false, false])
        expect(broken).toHaveBeenCalledTimes(1)
        expect(todos).toHaveBeenCalledTimes(3)
      })

      it("doesn't refetch a query whose function throws, though another component showing it would", () => {
        spyOn(TestBed.inject(ErrorHandler), 'handleError')

        const queryFn = answers()
        const { fixture } = mountHost(() => [
          // The component that the query asks first.
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            refetchOnWindowFocus: (): never => {
              throw new TypeError('broken')
            },
          })),
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            refetchOnWindowFocus: () => true,
          })),
        ])

        queryFn.calls.reset()
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).not.toHaveBeenCalled()
      })
    })
  })

  describe('refetchOnMount and retryOnMount', () => {
    it("loads a query with no data that hasn't failed, whatever refetchOnMount and retryOnMount say: a new one, or one whose first load was cancelled", () => {
      const prefetch = requests<string>()

      client
        .query({ queryKey: ['cancelled'], queryFn: prefetch.queryFn })
        .catch(() => undefined)
      client.cancelQueries({ queryKey: ['cancelled'] })

      expect(client.getQueryState(['cancelled'])).toEqual(
        jasmine.objectContaining({ status: 'pending', fetchStatus: 'idle' }),
      )

      const queryFn = answers()
      const options = { queryFn, refetchOnMount: false, retryOnMount: false }
      const created = mount(() => ({ queryKey: ['new'], ...options }))
      const cancelled = mount(() => ({ queryKey: ['cancelled'], ...options }))

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(created.result.data()).toBe('fresh')
      expect(cancelled.result.data()).toBe('fresh')
    })

    describe('refetchOnMount', () => {
      it("doesn't refetch stale data with false: the data shows as it is, and isFetchedAfterMount stays false until something fetches the key", () => {
        cache()

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnMount: false,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(result.data()).toBe('cached')
        expect(result.isFetching()).toBe(false)
        expect(result.isFetchedAfterMount()).toBe(false)

        void result.refetch()

        expect(result.data()).toBe('fresh')
        expect(result.isFetchedAfterMount()).toBe(true)
      })

      it("doesn't refetch data with false while it's invalidated", () => {
        cache()
        // Nothing shows the key, so the invalidation only marks it.
        void client.invalidateQueries({ queryKey: ['todos'] })

        expect(client.getQueryState(['todos'])?.isInvalidated).toBe(true)

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnMount: false,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(result.data()).toBe('cached')
      })

      it("doesn't refetch data with false once a refetch of it failed: the data and the error stay", () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnMount: false,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(result.data()).toBe('cached')
        expect(result.isRefetchError()).toBe(true)
        expect(result.error()?.message).toBe('down')
      })

      it("refetches fresh data with 'always': the data shows meanwhile, and isFetchedAfterMount turns true once the refetch lands", () => {
        cache()

        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnMount: 'always',
        }))

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.data()).toBe('cached')
        expect(result.isRefetching()).toBe(true)
        expect(result.isFetchedAfterMount()).toBe(false)

        resolve('fresh')

        expect(result.data()).toBe('fresh')
        expect(result.isFetchedAfterMount()).toBe(true)
      })

      it("joins a fetch in flight with 'always' rather than starting another", () => {
        cache()

        const prefetch = requests<string>()

        void client.query({ queryKey: ['todos'], queryFn: prefetch.queryFn })

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnMount: 'always',
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(prefetch.inFlight()).toBe(1)
        expect(prefetch.cancelled()).toBe(0)

        prefetch.resolve('prefetched')

        expect(result.data()).toBe('prefetched')
      })
    })

    describe('retryOnMount', () => {
      it('leaves the error up with false until something else fetches the query, such as refetch()', () => {
        failFetch()

        const { queryFn, resolve } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retryOnMount: false,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(result.isLoadingError()).toBe(true)
        expect(result.error()?.message).toBe('down')

        void result.refetch()

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.isLoading()).toBe(true)

        resolve('fresh')

        expect(result.data()).toBe('fresh')
      })

      it("leaves the error up with false, even with refetchOnMount: 'always'", () => {
        failFetch()

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnMount: 'always',
          retryOnMount: false,
        }))

        expect(queryFn).not.toHaveBeenCalled()
        expect(result.isLoadingError()).toBe(true)
      })

      it("doesn't decide for a query with data: a failed refetch of it is fetched again by refetchOnMount", () => {
        cache()
        failFetch()

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          retryOnMount: false,
        }))

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.data()).toBe('fresh')
      })

      it('fetches a query that failed with no data with true, whatever refetchOnMount says', () => {
        failFetch()

        const queryFn = answers()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnMount: false,
        }))

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(result.data()).toBe('fresh')
      })
    })

    describe('after the start', () => {
      it('fetches stale data and a failed query on a key switch, whatever refetchOnMount and retryOnMount say', () => {
        cache(['todo', 2])
        failFetch(['todo', 3])

        const asked: unknown[] = []
        const { fixture, result, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn: ({ queryKey }) => {
              asked.push(queryKey[1])

              return of(`todo ${String(queryKey[1])}`)
            },
            refetchOnMount: false,
            retryOnMount: false,
          }),
          1,
        )

        // Todo 1 has no data, so the start loads it.
        expect(asked).toEqual([1])

        value.set(2)
        fixture.detectChanges()

        expect(asked).toEqual([1, 2])
        expect(result.data()).toBe('todo 2')

        value.set(3)
        fixture.detectChanges()

        expect(asked).toEqual([1, 2, 3])
        expect(result.data()).toBe('todo 3')
      })

      it('fetches stale data and a failed query once enabled turns true, whatever refetchOnMount and retryOnMount say', () => {
        cache(['todo', 1])
        failFetch(['todo', 2])

        const queryFn = answers()
        const optionsFor =
          (key: QueryKey) =>
          (enabled: Signal<boolean>): QueryOptions<string> => ({
            queryKey: key,
            queryFn,
            enabled: enabled(),
            refetchOnMount: false,
            retryOnMount: false,
          })
        const stale = mount<string, Error, boolean>(
          optionsFor(['todo', 1]),
          false,
        )
        const failed = mount<string, Error, boolean>(
          optionsFor(['todo', 2]),
          false,
        )

        expect(queryFn).not.toHaveBeenCalled()

        stale.value.set(true)
        stale.fixture.detectChanges()
        failed.value.set(true)
        failed.fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(stale.result.data()).toBe('fresh')
        expect(failed.result.data()).toBe('fresh')
      })
    })

    describe('as functions', () => {
      it('asks refetchOnMount with the query when the component starts, and goes by a false answer', () => {
        void client.query({
          queryKey: ['todos'],
          queryFn: () => of('cached'),
          meta: { source: 'prefetch' },
        })

        const queryFn = answers()
        const refetchOnMount = jasmine
          .createSpy('refetchOnMount')
          .and.returnValue(false)
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          refetchOnMount,
        }))

        expect(refetchOnMount).toHaveBeenCalledOnceWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'prefetch' },
        })
        expect(queryFn).not.toHaveBeenCalled()
        expect(result.data()).toBe('cached')
      })

      it("goes by an 'always' answer, refetching fresh data", () => {
        cache()

        const queryFn = answers()

        mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: Infinity,
          refetchOnMount: () => 'always',
        }))

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('asks neither for a new query, nor after the start', () => {
        cache(['todo', 2])

        const queryFn = answers()
        const refetchOnMount = jasmine
          .createSpy('refetchOnMount')
          .and.returnValue(false)
        const retryOnMount = jasmine
          .createSpy('retryOnMount')
          .and.returnValue(false)
        const { fixture, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn,
            refetchOnMount,
            retryOnMount,
          }),
          1,
        )

        // Todo 1 is new: the start loads it without asking.
        expect(queryFn).toHaveBeenCalledTimes(1)

        value.set(2)
        fixture.detectChanges()

        // A key switch fetches stale data without asking either.
        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(refetchOnMount).not.toHaveBeenCalled()
        expect(retryOnMount).not.toHaveBeenCalled()
      })

      it('asks retryOnMount with the query that failed, and goes by its answer', () => {
        failFetch(['todos'], { source: 'prefetch' })

        const queryFn = answers()
        const retryOnMount = jasmine
          .createSpy('retryOnMount')
          .and.returnValue(false)
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retryOnMount,
        }))

        expect(retryOnMount).toHaveBeenCalledOnceWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'prefetch' },
        })
        expect(queryFn).not.toHaveBeenCalled()
        expect(result.isLoadingError()).toBe(true)

        // Another component that starts showing it gets true.
        retryOnMount.and.returnValue(true)
        mount(() => ({ queryKey: ['todos'], queryFn, retryOnMount }))

        expect(queryFn).toHaveBeenCalledTimes(1)
      })
    })

    it('takes both from withDefaultOptions, for every query', () => {
      reprovide(
        provideQueryClient(
          withDefaultOptions({
            queries: { refetchOnMount: false, retryOnMount: false },
          }),
        ),
      )
      cache()
      failFetch(['failed'])

      const queryFn = answers()
      const todos = mount(() => ({ queryKey: ['todos'], queryFn }))
      const failed = mount(() => ({ queryKey: ['failed'], queryFn }))

      expect(queryFn).not.toHaveBeenCalled()
      expect(todos.result.data()).toBe('cached')
      expect(failed.result.isLoadingError()).toBe(true)
    })
  })

  describe('staleTime', () => {
    describe("'static'", () => {
      it("doesn't refetch the data when a component starts showing it, with refetchOnMount 'always' too", () => {
        cache()

        const queryFn = answers()

        mount(() => ({ queryKey: ['todos'], queryFn, staleTime: 'static' }))
        mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: 'static',
          refetchOnMount: 'always',
        }))

        expect(queryFn).not.toHaveBeenCalled()
      })

      it("doesn't refetch the data on a key switch back to it", () => {
        const asked: unknown[] = []
        const { fixture, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn: ({ queryKey }) => {
              asked.push(queryKey[1])

              return of(`todo ${String(queryKey[1])}`)
            },
            staleTime: 'static',
          }),
          1,
        )

        value.set(2)
        fixture.detectChanges()
        value.set(1)
        fixture.detectChanges()

        expect(asked).toEqual([1, 2])
      })

      it("doesn't refetch the data when the user or the network comes back, with 'always' too", () => {
        const queryFn = answers()
        const { fixture } = mountHost(() => [
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            staleTime: 'static',
          })),
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            staleTime: 'static',
            refetchOnWindowFocus: 'always',
            refetchOnReconnect: 'always',
          })),
        ])

        leaveAndComeBack()
        goOfflineAndBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('lets an invalidation mark the query, but not refetch it', () => {
        const queryFn = answers()

        mount(() => ({ queryKey: ['todos'], queryFn, staleTime: 'static' }))
        void client.invalidateQueries({ queryKey: ['todos'] })

        expect(queryFn).toHaveBeenCalledTimes(1)
        expect(client.getQueryState(['todos'])?.isInvalidated).toBe(true)
      })

      it("doesn't refetch the data on refetchQueries()", () => {
        const queryFn = answers()

        mount(() => ({ queryKey: ['todos'], queryFn, staleTime: 'static' }))
        void client.refetchQueries({ queryKey: ['todos'] })

        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('still fetches the data on refetch() and by polling', fakeAsync(() => {
        const queryFn = answers()
        const { fixture, result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: 'static',
          refetchInterval: 100,
        }))

        void result.refetch()

        expect(queryFn).toHaveBeenCalledTimes(2)

        tick(100)

        expect(queryFn).toHaveBeenCalledTimes(3)

        fixture.destroy()
        flush()
      }))

      it("doesn't replace a refetch() of the data in flight on an invalidation or refetchQueries()", () => {
        const { queryFn, resolve, inFlight, cancelled } = requests<string>()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          staleTime: 'static',
        }))

        resolve('v1')
        void result.refetch()
        void client.invalidateQueries({ queryKey: ['todos'] })
        void client.refetchQueries({ queryKey: ['todos'] })

        expect(queryFn).toHaveBeenCalledTimes(2)
        expect(inFlight()).toBe(1)
        expect(cancelled()).toBe(0)

        resolve('v2')

        expect(result.data()).toBe('v2')
      })

      it('fetches a query that has no data like any other: a failed first load is tried again when the user comes back, and on an invalidation', () => {
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.returnValue(throwError(() => new Error('down')))
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: false,
          staleTime: 'static',
        }))

        leaveAndComeBack()
        fixture.detectChanges()
        void client.invalidateQueries({ queryKey: ['todos'] })

        expect(queryFn).toHaveBeenCalledTimes(3)
      })

      it('leaves data whose refetch failed as it is, its error included, until refetch() works', () => {
        let down = false
        const asked: unknown[] = []
        const queryFn = ({ queryKey }: QueryFunctionContext) => {
          asked.push(queryKey[1])

          return down
            ? throwError(() => new Error('down'))
            : of(`todo ${String(queryKey[1])}`)
        }
        const { fixture, result, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn,
            retry: false,
            staleTime: 'static',
          }),
          1,
        )

        down = true
        void result.refetch()

        // Another component starts showing it, the user and the network come
        // back, an invalidation and refetchQueries() come, and the key switches
        // away and back.
        mount(() => ({
          queryKey: ['todo', 1],
          queryFn,
          retry: false,
          staleTime: 'static',
        }))
        leaveAndComeBack()
        goOfflineAndBack()
        void client.invalidateQueries({ queryKey: ['todo', 1] })
        void client.refetchQueries({ queryKey: ['todo', 1] })
        fixture.detectChanges()
        value.set(2)
        fixture.detectChanges()
        value.set(1)
        fixture.detectChanges()

        expect(asked).toEqual([1, 1, 2])
        expect(result.data()).toBe('todo 1')
        expect(result.isRefetchError()).toBe(true)

        down = false
        void result.refetch()

        expect(result.isSuccess()).toBe(true)
      })

      it("doesn't refetch the data on an invalidation while any component shows it with 'static', even a disabled one", () => {
        const queryFn = answers()

        mountHost(() => [
          injectQuery(() => ({ queryKey: ['todos'], queryFn })),
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            staleTime: 'static',
          })),
          injectQuery(() => ({ queryKey: ['report'], queryFn })),
          injectQuery(() => ({
            queryKey: ['report'],
            queryFn,
            staleTime: 'static',
            enabled: false,
          })),
        ])

        queryFn.calls.reset()
        void client.invalidateQueries()

        expect(queryFn).not.toHaveBeenCalled()
      })

      it('still refetches the data when the user comes back, for a component that shows it with a number of ms', () => {
        const queryFn = answers()
        const { fixture } = mountHost(() => [
          injectQuery(() => ({
            queryKey: ['todos'],
            queryFn,
            staleTime: 'static',
          })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn })),
        ])

        queryFn.calls.reset()
        leaveAndComeBack()
        fixture.detectChanges()

        expect(queryFn).toHaveBeenCalledTimes(1)
      })
    })

    describe('as a function of the query', () => {
      type Order = { status: 'open' | 'closed' }

      it('is asked with the query, and goes by its answer', () => {
        const queryFn = answers()
        const staleTime = jasmine
          .createSpy('staleTime')
          .and.returnValue('static')

        mount(() => ({
          queryKey: ['todos'],
          queryFn,
          meta: { source: 'component' },
          staleTime,
        }))
        void client.invalidateQueries({ queryKey: ['todos'] })

        expect(staleTime).toHaveBeenCalledWith({
          queryKey: ['todos'],
          queryHash: '["todos"]',
          state: client.getQueryState(['todos']),
          meta: { source: 'component' },
        })
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("isn't asked while the query has no data: a key switch, the user coming back and query() fetch it without asking", () => {
        const staleTime = jasmine
          .createSpy('staleTime')
          .and.returnValue('static')
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.returnValue(throwError(() => new Error('down')))
        const { fixture, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn,
            retry: false,
            staleTime,
          }),
          1,
        )

        value.set(2)
        fixture.detectChanges()
        leaveAndComeBack()
        fixture.detectChanges()
        client
          .query({ queryKey: ['todo', 3], queryFn, staleTime })
          .catch(() => undefined)

        // Todo 1, then 2 on the switch and again when the user comes back,
        // then 3 for query().
        expect(queryFn).toHaveBeenCalledTimes(4)
        expect(staleTime).not.toHaveBeenCalled()
      })

      it("lets each query's data say how long it stays fresh, such as an order that's closed", () => {
        const closed = jasmine
          .createSpy<() => Observable<Order>>('closed')
          .and.returnValue(of({ status: 'closed' }))
        const open = jasmine
          .createSpy<() => Observable<Order>>('open')
          .and.returnValue(of({ status: 'open' }))
        const staleTime = ({ state }: QuerySnapshot<Order>) =>
          state.data?.status === 'closed' ? 'static' : 0

        client.setQueryData<Order>(['order', 1], { status: 'closed' })
        client.setQueryData<Order>(['order', 2], { status: 'open' })
        mountHost(() => [
          injectQuery(() => ({
            queryKey: ['order', 1],
            queryFn: closed,
            staleTime,
          })),
          injectQuery(() => ({
            queryKey: ['order', 2],
            queryFn: open,
            staleTime,
          })),
        ])

        // The open order refetches when its component starts, the closed one
        // doesn't.
        expect(closed).not.toHaveBeenCalled()
        expect(open).toHaveBeenCalledTimes(1)

        void client.invalidateQueries({ queryKey: ['order'] })

        expect(closed).not.toHaveBeenCalled()
        expect(open).toHaveBeenCalledTimes(2)
      })

      it('takes one from withDefaultOptions, asked for each query', () => {
        reprovide(
          provideQueryClient(
            withDefaultOptions({
              queries: {
                // Countries don't change while the app runs.
                staleTime: ({ queryKey }) =>
                  queryKey[0] === 'countries' ? 'static' : 0,
              },
            }),
          ),
        )

        const countries = answers()
        const todos = answers()

        mountHost(() => [
          injectQuery(() => ({ queryKey: ['countries'], queryFn: countries })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn: todos })),
        ])
        void client.invalidateQueries()

        expect(countries).toHaveBeenCalledTimes(1)
        expect(todos).toHaveBeenCalledTimes(2)
      })

      it("counts a function that throws as one that says 'static', so an invalidation still refetches the other queries, and doesn't throw", () => {
        let throws = false
        const broken = answers()
        const todos = answers()

        mountHost(() => [
          // The first query in the cache, so the invalidation comes to it
          // first.
          injectQuery(() => ({
            queryKey: ['broken'],
            queryFn: broken,
            staleTime: () => {
              if (throws) throw new TypeError('broken')

              return 0
            },
          })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn: todos })),
        ])

        throws = true

        expect(() => void client.invalidateQueries()).not.toThrow()
        expect(broken).toHaveBeenCalledTimes(1)
        expect(todos).toHaveBeenCalledTimes(2)
      })

      it('hands what it throws to Angular when a component starts showing cached data, and fetches nothing', () => {
        cache()

        const error = new TypeError('broken')
        const queryFn = answers()

        expect(() =>
          mount(() => ({
            queryKey: ['todos'],
            queryFn,
            staleTime: (): never => {
              throw error
            },
          })),
        ).toThrow(error)
        expect(queryFn).not.toHaveBeenCalled()
      })

      it('hands what it throws to Angular on a key switch to cached data and once the options turn enabled on, and fetches nothing', () => {
        cache(['todo', 2])

        const error = new TypeError('broken')
        const enabled = signal(true)
        const queryFn = answers()
        const { fixture, value } = mount(
          (id) => ({
            queryKey: ['todo', id()],
            queryFn,
            enabled: enabled(),
            staleTime: (): never => {
              throw error
            },
          }),
          1,
        )

        expect(() => {
          value.set(2)
          fixture.detectChanges()
        }).toThrow(error)

        enabled.set(false)
        fixture.detectChanges()

        expect(() => {
          enabled.set(true)
          fixture.detectChanges()
        }).toThrow(error)
        // Only the load of todo 1, which had no data to ask about.
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it("hands what it throws as the user or the network comes back to the app's ErrorHandler, and still refetches the other queries", () => {
        const handleError = spyOn(TestBed.inject(ErrorHandler), 'handleError')
        const error = new TypeError('broken')
        let throws = false
        const broken = answers()
        const todos = answers()
        const { fixture } = mountHost(() => [
          injectQuery(() => ({
            queryKey: ['broken'],
            queryFn: broken,
            staleTime: () => {
              if (throws) throw error

              return 0
            },
          })),
          injectQuery(() => ({ queryKey: ['todos'], queryFn: todos })),
        ])

        throws = true
        leaveAndComeBack()
        goOfflineAndBack()
        fixture.detectChanges()

        expect(handleError.calls.allArgs()).toEqual([[error], [error]])
        expect(broken).toHaveBeenCalledTimes(1)
        expect(todos).toHaveBeenCalledTimes(3)
      })
    })
  })

  describe('cancelRefetch', () => {
    it('invalidate cancels an in-flight fetch of a query with data and starts a fresh one', fakeAsync(() => {
      const subjects = [new Subject<string>(), new Subject<string>()]
      let call = 0
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => subjects[call++])

      client.setQueryData(['c'], 'cached')

      const { fixture, result } = mount<string>(() => ({
        queryKey: ['c'],
        queryFn,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.isFetching()).toBe(true)

      client.invalidateQueries({ queryKey: ['c'] })
      fixture.detectChanges()

      // The first fetch was cancelled; a second one is now in flight.
      expect(queryFn).toHaveBeenCalledTimes(2)

      // Late emission from the cancelled fetch is ignored.
      subjects[0].next('stale')
      subjects[0].complete()
      subjects[1].next('fresh')
      subjects[1].complete()
      tick()

      expect(result.data()).toBe('fresh')
    }))

    it('refetch() cancels an in-flight fetch of a query with data and starts a fresh one', () => {
      const { queryFn, inFlight, cancelled, resolve } = requests<string>()

      client.setQueryData(['c'], 'cached')

      const { result } = mount(() => ({ queryKey: ['c'], queryFn }))

      result.refetch()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(cancelled()).toBe(1)
      expect(inFlight()).toBe(1)

      resolve('fresh')

      expect(result.data()).toBe('fresh')
    })

    it('counts data seeded with initialData as data, whenever it is stamped: a request replaces the fetch in flight', fakeAsync(() => {
      const { queryFn, cancelled } = requests<string>()

      mount(() => ({
        queryKey: ['todos'],
        queryFn,
        initialData: 'seed',
        initialDataUpdatedAt: 0,
      }))
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(cancelled()).toBe(1)
    }))

    it('counts null as data: a request replaces the fetch in flight', fakeAsync(() => {
      const { queryFn, cancelled } = requests<string | null>()

      // null says there's nothing there, and still counts as data.
      client.setQueryData<string | null>(['todo'], null)
      mount(() => ({ queryKey: ['todo'], queryFn }))
      client.invalidateQueries({ queryKey: ['todo'] })

      expect(cancelled()).toBe(1)
    }))

    it('replaces the fetch in flight of a query whose refetch failed, as it holds data', fakeAsync(() => {
      const { queryFn, cancelled, fail } = requests<string>()

      client.setQueryData(['todos'], 'cached')

      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      fail(new Error('down'))
      flushMicrotasks()

      expect(result.status()).toBe('error')

      result.refetch()
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(cancelled()).toBe(1)
      expect(queryFn).toHaveBeenCalledTimes(3)
    }))

    it('aborts the signal of the fetch it replaces', () => {
      const contexts: QueryFunctionContext[] = []
      const { queryFn } = requests<string>()

      client.setQueryData(['c'], 'cached')

      const { result } = mount(() => ({
        queryKey: ['c'],
        queryFn: (context) => {
          contexts.push(context)

          return queryFn()
        },
      }))

      result.refetch()

      expect(contexts.map(({ signal }) => signal.aborted)).toEqual([
        true,
        false,
      ])
    })

    it('lets the fetch it starts run on as the component leaves, though the one it replaced reads its signal late', fakeAsync(() => {
      const token = deferred()
      const response = deferred<string>()
      let calls = 0

      client.setQueryData(['todos'], 'cached')

      const { fixture, result } = mount<string>(() => ({
        queryKey: ['todos'],
        queryFn: async (context) => {
          calls++

          if (calls === 1) {
            // It checks its signal once it has a token, by when it has been
            // replaced.
            await token.promise
            context.signal.throwIfAborted()

            return new Promise<string>(() => undefined)
          }

          // It doesn't read its signal, so its request runs to the end.
          return response.promise
        },
      }))

      result.refetch()
      token.resolve()
      flushMicrotasks()
      fixture.destroy()
      response.resolve('landed')
      flushMicrotasks()

      expect(calls).toBe(2)
      expect(client.getQueryData(['todos'])).toBe('landed')
    }))

    it('refetch() with cancelRefetch: false waits for the fetch in flight instead of replacing it', fakeAsync(() => {
      const { queryFn, inFlight, cancelled, resolve } = requests<string>()

      client.setQueryData(['c'], 'cached')

      const { result } = mount(() => ({ queryKey: ['c'], queryFn }))
      const refetched = settled(result.refetch({ cancelRefetch: false }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(cancelled()).toBe(0)
      expect(inFlight()).toBe(1)

      resolve('fresh')
      flushMicrotasks()

      expect(refetched.value).toEqual({ data: 'fresh', error: null })
    }))

    it('refetch() with cancelRefetch: false waits for a first load in flight, and fetches nothing after it', fakeAsync(() => {
      const { queryFn, cancelled, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['c'], queryFn }))
      const refetched = settled(result.refetch({ cancelRefetch: false }))

      resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(cancelled()).toBe(0)
      expect(result.isFetching()).toBe(false)
      expect(refetched.value).toEqual({ data: 'first', error: null })
    }))

    it('refetch() with cancelRefetch: false fetches when nothing is in flight, even a disabled query', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['c'],
        queryFn,
        enabled: false,
      }))
      const refetched = settled(result.refetch({ cancelRefetch: false }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      resolve('fetched')
      flushMicrotasks()

      expect(refetched.value).toEqual({ data: 'fetched', error: null })
    }))
  })

  // A query with no data yet: a refetch asked for while its first load runs
  // lets the load land and show, then the query is fetched once more, however
  // many refetches were asked for meanwhile. Whoever asked waits for that
  // refetch. With data, a request replaces the fetch in flight instead (see
  // cancelRefetch).
  describe('a refetch asked for during the first load', () => {
    it('invalidateQueries() lets the first load land and show, then refetches once', fakeAsync(() => {
      const { queryFn, cancelled, resolve } = requests<string>()
      // Two components on the key: still one load, and one refetch.
      const { results } = mountMany(2, () => ({
        queryKey: ['todos'],
        queryFn,
      }))
      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(cancelled()).toBe(0)

      resolve('first')
      flushMicrotasks()

      // The load shows, and the refetch after it is in flight.
      expect(results.map((result) => result.data())).toEqual(['first', 'first'])
      expect(results[0].isFetching()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(invalidated).toEqual({})

      resolve('fresh')
      flushMicrotasks()

      expect(results[0].data()).toBe('fresh')
      expect(results[0].isFetching()).toBe(false)
      expect(invalidated).toEqual({ value: undefined })
    }))

    it('refetch() lets the first load land and show, then refetches once, and resolves with what that brings', fakeAsync(() => {
      const { queryFn, cancelled, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))
      const refetched = settled(result.refetch())

      expect(cancelled()).toBe(0)

      resolve('first')
      flushMicrotasks()

      expect(result.data()).toBe('first')
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(refetched).toEqual({})

      resolve('fresh')
      flushMicrotasks()

      expect(refetched.value).toEqual({ data: 'fresh', error: null })
    }))

    it('refetchQueries() lets the first load land and show, then refetches once, and resolves after that', fakeAsync(() => {
      const { queryFn, cancelled, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))
      const refetched = settled(client.refetchQueries({ queryKey: ['todos'] }))

      expect(cancelled()).toBe(0)

      resolve('first')
      flushMicrotasks()

      expect(result.data()).toBe('first')
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(refetched).toEqual({})

      resolve('fresh')
      flushMicrotasks()

      expect(refetched).toEqual({ value: undefined })
    }))

    it('runs one refetch after the first load however many are asked for during it', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))
      const asked = [
        settled(client.invalidateQueries({ queryKey: ['todos'] })),
        settled(result.refetch()),
        settled(client.refetchQueries({ queryKey: ['todos'] })),
        settled(client.invalidateQueries({ queryKey: ['todos'] })),
      ]

      resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(asked).toEqual([{}, {}, {}, {}])

      resolve('fresh')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('fresh')
      expect(asked.map((promise) => 'value' in promise)).toEqual([
        true,
        true,
        true,
        true,
      ])
    }))

    it('refetches after a first load that failed', fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todo', 1],
        queryFn,
        retry: false,
      }))
      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todo', 1] }),
      )

      // Say the todo was still being created.
      fail(new Error('404'))
      flushMicrotasks()

      // The refetch is in flight at once, so the query reads as a first load.
      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.status()).toBe('pending')
      expect(result.error()).toBeNull()
      expect(invalidated).toEqual({})

      resolve('created')
      flushMicrotasks()

      expect(result.data()).toBe('created')
      expect(invalidated).toEqual({ value: undefined })
    }))

    it('needs no refetch once a retry started after the request', fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))
      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      fail(new Error('blip'))
      tick(10)

      // The retry went out after the invalidation, so it reads the data
      // after it.
      expect(queryFn).toHaveBeenCalledTimes(2)

      resolve('after')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('after')
      expect(invalidated).toEqual({ value: undefined })
    }))

    it('still refetches when the request comes during the last attempt', fakeAsync(() => {
      const { queryFn, fail, resolve, cancelled } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))

      fail(new Error('blip'))
      tick(10)
      // The retry is in flight: it may have read the data before this.
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(cancelled()).toBe(0)

      resolve('retried')
      flushMicrotasks()

      expect(result.data()).toBe('retried')
      expect(queryFn).toHaveBeenCalledTimes(3)
    }))

    it('still refetches when one request comes during the first attempt and another during the last', fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))

      client.invalidateQueries({ queryKey: ['todos'] })
      fail(new Error('blip'))
      tick(10)
      // The retry went out after the first request, not after this one.
      client.invalidateQueries({ queryKey: ['todos'] })
      resolve('retried')
      flushMicrotasks()

      expect(result.data()).toBe('retried')
      expect(queryFn).toHaveBeenCalledTimes(3)
    }))

    it('leaves the signal of the first load alone, and gives the refetch after it a new one', fakeAsync(() => {
      const contexts: QueryFunctionContext[] = []
      const { queryFn, resolve } = requests<string>()

      mount(() => ({
        queryKey: ['todos'],
        queryFn: (context) => {
          contexts.push(context)

          return queryFn()
        },
      }))
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(contexts[0].signal.aborted).toBe(false)

      resolve('first')
      flushMicrotasks()

      expect(contexts.length).toBe(2)
      expect(contexts[1].signal).not.toBe(contexts[0].signal)
      expect(contexts.map(({ signal }) => signal.aborted)).toEqual([
        false,
        false,
      ])
    }))

    it('drops the refetch when the first load is cancelled', fakeAsync(() => {
      const { queryFn, inFlight } = requests<string>()

      mount(() => ({ queryKey: ['todos'], queryFn }))

      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      client.cancelQueries({ queryKey: ['todos'] })
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(inFlight()).toBe(0)
      // It never rejects, though the refetch it waited for won't come.
      expect(invalidated).toEqual({ value: undefined })
    }))

    it('drops the refetch when the last component leaves a load that runs on, and keeps what lands stale', fakeAsync(() => {
      const { queryFn, requests: sent } = promiseRequests<string>()
      const options = () => ({
        queryKey: ['todos'],
        queryFn,
        staleTime: Infinity,
      })
      const { fixture } = mount(options)
      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      fixture.destroy()
      sent[0].resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['todos'])).toBe('first')
      expect(invalidated).toEqual({ value: undefined })

      // The data may predate the invalidation: the next component refetches
      // it, whatever its staleTime.
      mount(options)

      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it('lets a request replace the load once data is written during it, and the earlier callers wait for what replaces it', fakeAsync(() => {
      const { queryFn, cancelled, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))
      const first = settled(client.invalidateQueries({ queryKey: ['todos'] }))

      client.setQueryData(['todos'], 'written')

      // The query has data now, so this one replaces the load.
      const second = settled(client.invalidateQueries({ queryKey: ['todos'] }))

      expect(cancelled()).toBe(1)

      resolve('fresh')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('fresh')
      expect([first, second]).toEqual([
        { value: undefined },
        { value: undefined },
      ])
    }))

    it('keeps the app busy until the refetch after the first load lands', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()

      mount(() => ({ queryKey: ['todos'], queryFn }))
      client.invalidateQueries({ queryKey: ['todos'] })

      resolve('first')

      expect(appIsStable()).toBe(false)

      resolve('fresh')

      expect(appIsStable()).toBe(true)
    }))

    it('fetches the refetch as a component still on the key would, after the one that asked moved on', fakeAsync(() => {
      const sent: Array<{ id: number; response: Subject<string> }> = []
      const api = (id: number): Subject<string> => {
        const response = new Subject<string>()

        sent.push({ id, response })

        return response
      }
      // queryFn reads the id only when it runs, as `() => api(this.id())`
      // does.
      const options = (id: Signal<number>) => ({
        queryKey: ['todo', id()],
        queryFn: () => api(id()),
      })
      const first = mount<string, Error, number>(options, 1)

      mount(options, 1)
      client.invalidateQueries({ queryKey: ['todo', 1] })

      // The component that asked first moves on to another todo.
      first.value.set(2)
      first.fixture.detectChanges()

      sent[0].response.next('todo 1')
      sent[0].response.complete()
      flushMicrotasks()

      // Todo 1 is refetched as the component still showing it fetches it.
      expect(sent.map((request) => request.id)).toEqual([1, 2, 1])
      expect(client.getQueryData(['todo', 1])).toBe('todo 1')
    }))

    it("drops the refetch once the component that asked moved on and those left don't want the query fetched", fakeAsync(() => {
      const sent: Array<{ id: number; response: Subject<string> }> = []
      const api = (id: number): Subject<string> => {
        const response = new Subject<string>()

        sent.push({ id, response })

        return response
      }
      // queryFn reads the id only when it runs, as `() => api(this.id())`
      // does.
      const asking = mount<string, Error, number>(
        (id) => ({ queryKey: ['todo', id()], queryFn: () => api(id()) }),
        1,
      )

      mount<string, Error, number>(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => api(id()),
          enabled: false,
        }),
        1,
      )

      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todo', 1] }),
      )

      // The component that asked moves on to another todo.
      asking.value.set(2)
      asking.fixture.detectChanges()

      sent[0].response.next('todo 1')
      sent[0].response.complete()
      flushMicrotasks()

      // A disabled component doesn't refetch on invalidation, and the one
      // that asked would fetch todo 2 now.
      expect(sent.map((request) => request.id)).toEqual([1, 2])
      expect(client.getQueryData(['todo', 1])).toBe('todo 1')
      expect(invalidated).toEqual({ value: undefined })
    }))

    it('runs the refetch a disabled component asked for during a first load someone else started', fakeAsync(() => {
      const load = new Subject<string>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('report'))

      // A prefetch is the first load.
      client.fetchQuery(['report'], () => load)

      // Fetched only by hand: refetch() ignores enabled.
      const { result } = mount(() => ({
        queryKey: ['report'],
        queryFn,
        enabled: false,
      }))
      const refetched = settled(result.refetch())

      expect(queryFn).not.toHaveBeenCalled()

      load.next('prefetched')
      load.complete()
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(refetched.value).toEqual({ data: 'report', error: null })
    }))

    it('lets refetch() start over a first load that hangs once cancelQueries() stopped it', () => {
      const { queryFn, inFlight } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      // The first request never answers, and refetch() waits for it.
      result.refetch()

      expect(queryFn).toHaveBeenCalledTimes(1)

      client.cancelQueries({ queryKey: ['todos'] })
      result.refetch()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(inFlight()).toBe(1)
    })

    it('drops the refetch() of a component that goes away during its first load', fakeAsync(() => {
      const { queryFn, requests: sent } = promiseRequests<string>()
      const { fixture, result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
      }))
      const refetched = settled(result.refetch())

      // The request runs on: a promise can't be aborted.
      fixture.destroy()
      sent[0].resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect('value' in refetched).toBe(true)
    }))

    it('runs the refetch a caller asked for with its own queryFn, whatever components asked after it', fakeAsync(() => {
      const sent: Array<{ id: number; response: Subject<string> }> = []
      const api = (id: number): Subject<string> => {
        const response = new Subject<string>()

        sent.push({ id, response })

        return response
      }
      const asking = mount<string, Error, number>(
        (id) => ({ queryKey: ['todo', id()], queryFn: () => api(id()) }),
        1,
      )

      mount<string, Error, number>(
        (id) => ({
          queryKey: ['todo', id()],
          queryFn: () => api(id()),
          enabled: false,
        }),
        1,
      )

      const callerFn = jasmine
        .createSpy('callerFn')
        .and.returnValue(of('todo 1, fresh'))
      const fetched = settled(
        client.fetchQuery(['todo', 1], callerFn, { cancelRefetch: true }),
      )

      // A component asks too, then moves on to another todo.
      client.invalidateQueries({ queryKey: ['todo', 1] })
      asking.value.set(2)
      asking.fixture.detectChanges()

      sent[0].response.next('todo 1')
      sent[0].response.complete()
      flushMicrotasks()

      expect(callerFn).toHaveBeenCalledTimes(1)
      expect(sent.map((request) => request.id)).toEqual([1, 2])
      expect(fetched.value).toBe('todo 1, fresh')
      expect(client.getQueryData(['todo', 1])).toBe('todo 1, fresh')
    }))

    it('runs the refetch an invalidation queued as the first enabled component would', fakeAsync(() => {
      const load = new Subject<string>()
      const shownFirst = jasmine
        .createSpy('shownFirst')
        .and.returnValues(load, of('a, fresh'))
      const shownLast = jasmine.createSpy('shownLast').and.returnValue(of('b'))

      mount(() => ({ queryKey: ['todos'], queryFn: shownFirst }))

      const last = mount(() => ({ queryKey: ['todos'], queryFn: shownLast }))

      client.invalidateQueries({ queryKey: ['todos'] })
      load.next('a')
      load.complete()
      flushMicrotasks()

      expect(shownFirst).toHaveBeenCalledTimes(2)
      expect(shownLast).not.toHaveBeenCalled()
      expect(last.result.data()).toBe('a, fresh')
    }))

    it("retries the refetch an invalidation queued as the component's retry says", fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))

      client.invalidateQueries({ queryKey: ['todos'] })
      resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)

      fail(new Error('blip'))
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(3)

      resolve('fresh')
      flushMicrotasks()

      expect(result.data()).toBe('fresh')
    }))

    it("runs a component's refetch() as that component would, not as another one shown first", fakeAsync(() => {
      const load = new Subject<string>()
      const shownFirst = jasmine
        .createSpy('shownFirst')
        .and.returnValues(load, of('a, fresh'))
      const shownLast = jasmine.createSpy('shownLast').and.returnValue(of('b'))

      mount(() => ({ queryKey: ['todos'], queryFn: shownFirst }))

      const last = mount(() => ({ queryKey: ['todos'], queryFn: shownLast }))
      const refetched = settled(last.result.refetch())

      load.next('a')
      load.complete()
      flushMicrotasks()

      // As its refetch() would with data: with its own options.
      expect(shownFirst).toHaveBeenCalledTimes(1)
      expect(shownLast).toHaveBeenCalledTimes(1)
      expect(refetched.value).toEqual({ data: 'b', error: null })
    }))

    it("retries the refetch a component's refetch() queued as its retry says", fakeAsync(() => {
      const { queryFn, fail, resolve } = requests<string>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 1,
        retryDelay: 10,
      }))
      const refetched = settled(result.refetch())

      resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)

      fail(new Error('blip'))
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(3)

      resolve('fresh')
      flushMicrotasks()

      expect(refetched.value).toEqual({ data: 'fresh', error: null })
    }))

    it('runs the refetch as the component that asked last would, when several ask by hand', fakeAsync(() => {
      const load = new Subject<string>()
      const askedFirst = jasmine
        .createSpy('askedFirst')
        .and.returnValues(load, of('a, fresh'))
      const askedLast = jasmine.createSpy('askedLast').and.returnValue(of('b'))
      const first = mount(() => ({ queryKey: ['todos'], queryFn: askedFirst }))
      const last = mount(() => ({ queryKey: ['todos'], queryFn: askedLast }))
      const refetchedFirst = settled(first.result.refetch())
      const refetchedLast = settled(last.result.refetch())

      load.next('a')
      load.complete()
      flushMicrotasks()

      // One refetch, with the options of the last to ask, as fetchQuery()
      // takes those of the last call; both wait for it.
      expect(askedFirst).toHaveBeenCalledTimes(1)
      expect(askedLast).toHaveBeenCalledTimes(1)
      expect(refetchedFirst.value).toEqual({ data: 'b', error: null })
      expect(refetchedLast.value).toEqual({ data: 'b', error: null })
    }))

    it("doesn't refetch with the queryFn of a component whose key moved on before change detection", fakeAsync(() => {
      const sent: Array<{ id: number; response: Subject<string> }> = []
      const api = (id: number): Subject<string> => {
        const response = new Subject<string>()

        sent.push({ id, response })

        return response
      }
      const id = signal(1)

      mount(() => ({ queryKey: ['todo', id()], queryFn: () => api(id()) }))
      client.invalidateQueries({ queryKey: ['todo', 1] })

      // The key moves on, and the first load lands before change detection
      // has moved the component to the next query.
      id.set(2)
      sent[0].response.next('todo 1')
      sent[0].response.complete()
      flushMicrotasks()

      // Its queryFn would fetch todo 2 now: nothing fetches into todo 1.
      expect(sent.map((request) => request.id)).toEqual([1])
      expect(client.getQueryData(['todo', 1])).toBe('todo 1')
    }))

    it('runs the refetch an invalidation queued as the first enabled component would, not as a disabled one shown first', fakeAsync(() => {
      const watcherFn = jasmine.createSpy('watcherFn').and.returnValue(EMPTY)

      // Only watches the cache, as the Query Client page suggests, and is
      // mounted first, as in an app shell.
      mount(() => ({ queryKey: ['todos'], queryFn: watcherFn, enabled: false }))

      const { queryFn, resolve } = requests<string>()
      const list = mount(() => ({ queryKey: ['todos'], queryFn }))

      client.invalidateQueries({ queryKey: ['todos'] })
      resolve('first')
      flushMicrotasks()

      expect(watcherFn).not.toHaveBeenCalled()
      expect(queryFn).toHaveBeenCalledTimes(2)

      resolve('fresh')
      flushMicrotasks()

      expect(list.result.data()).toBe('fresh')
      expect(list.result.error()).toBeNull()
    }))

    it('drops the refetch an invalidation queued once the only component showing the key is disabled, and keeps the stale mark', fakeAsync(() => {
      const enabled = signal(true)
      const { queryFn, resolve } = requests<string>()
      const { fixture } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        enabled: enabled(),
        staleTime: Infinity,
      }))
      const invalidated = settled(
        client.invalidateQueries({ queryKey: ['todos'] }),
      )

      // Say the user signs out: the query is turned off while it loads.
      enabled.set(false)
      fixture.detectChanges()
      resolve('first')
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(invalidated).toEqual({ value: undefined })

      // Still marked stale: turned on again, it refetches, although its
      // staleTime would keep the data fresh.
      enabled.set(true)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it("runs a disabled component's refetch() with its own options, not those of another disabled one shown first", fakeAsync(() => {
      const watcherFn = jasmine.createSpy('watcherFn').and.returnValue(EMPTY)

      // Only watches the cache, and is mounted first.
      mount(() => ({
        queryKey: ['report'],
        queryFn: watcherFn,
        enabled: false,
      }))

      const { queryFn, resolve } = requests<string>()
      // Fetched only by hand: refetch() ignores enabled.
      const report = mount(() => ({
        queryKey: ['report'],
        queryFn,
        enabled: false,
      }))

      report.result.refetch()

      // Clicked again while the first load runs.
      const again = settled(report.result.refetch())

      resolve('first')
      flushMicrotasks()

      expect(watcherFn).not.toHaveBeenCalled()
      expect(queryFn).toHaveBeenCalledTimes(2)

      resolve('second')
      flushMicrotasks()

      expect(again.value).toEqual({ data: 'second', error: null })
    }))

    it("doesn't let invalidations that keep coming in starve the first load", fakeAsync(() => {
      const { queryFn, starts } = timed(3000)
      const { fixture, result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
      }))
      // Say a websocket message invalidates the list every 2 s.
      const messages = setInterval(
        () => client.invalidateQueries({ queryKey: ['todos'] }),
        2000,
      )

      elapse(2990, fixture)

      expect(result.data()).toBeUndefined()
      expect(starts).toEqual([0])

      elapse(10, fixture)

      // The first load shows as it lands, 3 s in, and the refetch follows.
      expect(result.data()).toBe(1)
      expect(starts).toEqual([0, 3000])

      clearInterval(messages)
      flush()
    }))
  })

  describe('dependent queries', () => {
    it('runs the dependent query only after the first resolves', fakeAsync(() => {
      const userId = new Subject<number>()
      const userFn = jasmine.createSpy('userFn').and.returnValue(userId)
      const postsFn = jasmine
        .createSpy('postsFn')
        .and.callFake(() => of(['post']))

      @Component({ template: '' })
      class Host {
        readonly user = injectQuery<number>(() => ({
          queryKey: ['user'],
          queryFn: userFn,
        }))

        readonly posts = injectQuery<string[]>(() => ({
          queryKey: ['posts', this.user.data()],
          queryFn: postsFn,
          enabled: this.user.data() !== undefined,
        }))
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()

      // First query in flight, dependent one is still gated off.
      expect(postsFn).not.toHaveBeenCalled()
      expect(fixture.componentInstance.posts.isPending()).toBe(true)

      userId.next(1)
      userId.complete()
      tick()
      fixture.detectChanges()

      expect(postsFn).toHaveBeenCalledTimes(1)
      expect(fixture.componentInstance.posts.data()).toEqual(['post'])
    }))
  })

  describe('refetch uses live options', () => {
    it('reads the current queryKey signal at refetch time', () => {
      const id = signal(1)
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(`v${id()}`))
      const { result } = mount(() => ({
        queryKey: ['item', id()],
        queryFn,
        staleTime: Infinity,
      }))

      expect(queryFn).toHaveBeenCalledTimes(1)

      // Change the key but do NOT run change detection: refetch must still
      // target the current signal value, not the observed (stale) query.
      id.set(2)
      result.refetch()

      expect(client.getQueryData(['item', 2])).toBe('v2')
    })
  })

  // Only the options a fetch runs with reach it. Options built on an object
  // shared with something else, a scroll setting say, may hold other fields
  // too, which a literal couldn't.
  it('fetches with the options it knows, whatever else its options object holds', fakeAsync(() => {
    const shared = { behavior: 'smooth' }
    const queryFn = jasmine
      .createSpy('queryFn')
      .and.returnValues(of(1), of(2), of(3))
    const { result } = mount(() => ({
      ...shared,
      queryKey: ['todos'],
      queryFn,
    }))

    expect(result.data()).toBe(1)

    result.refetch()
    flushMicrotasks()

    expect(result.data()).toBe(2)

    client.invalidateQueries({ queryKey: ['todos'] })
    flushMicrotasks()

    expect(result.data()).toBe(3)
    expect(result.error()).toBeNull()
  }))

  // optionsFn may read what a component only has once it's rendered: its
  // inputs, and fields declared after the query. So it must not run while the
  // host is being constructed.
  describe('options evaluation', () => {
    it('does not call optionsFn while the host is being constructed', () => {
      const optionsFn = jasmine
        .createSpy('optionsFn')
        .and.returnValue({ queryKey: ['lazy'], queryFn: () => of(1) })

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery<number>(optionsFn)
      }

      const fixture = TestBed.createComponent(Host)

      expect(optionsFn).not.toHaveBeenCalled()

      fixture.detectChanges()

      expect(optionsFn).toHaveBeenCalled()
      expect(fixture.componentInstance.result.data()).toBe(1)
    })

    it('reads an input.required bound by the parent template', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake((id: number) => of(`todo-${id}`))
      const { fixture, result, value } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn: () => queryFn(id()) }),
        1,
      )

      expect(result.data()).toBe('todo-1')

      value.set(2)
      fixture.detectChanges()

      expect(result.data()).toBe('todo-2')
      expect(queryFn.calls.allArgs()).toEqual([[1], [2]])
    })

    it('reads a field declared after the query', () => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('ready'))

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery(() => ({
          queryKey: ['later'],
          queryFn,
          enabled: this.ready(),
        }))

        // Declared after the query on purpose: it doesn't exist yet while the
        // query is being created.
        readonly ready = signal(false)
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()

      expect(queryFn).not.toHaveBeenCalled()

      fixture.componentInstance.ready.set(true)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(fixture.componentInstance.result.data()).toBe('ready')
    })

    it('sees cached data and initialData when read before the first effect run', () => {
      // staleTime 0: once the fetch effect runs, both refetch in the
      // background. That no fetch has happened yet by ngOnInit is the proof
      // that the read came first.
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('fresh'))
      let seenInOnInit: unknown[] = []

      client.setQueryData(['cached', 1], 'from cache')

      @Component({ selector: 'app-host', template: '' })
      class Host implements OnInit {
        readonly id = input.required<number>()

        readonly cached = injectQuery(() => ({
          queryKey: ['cached', this.id()],
          queryFn,
        }))

        readonly seeded = injectQuery(() => ({
          queryKey: ['seeded', this.id()],
          queryFn,
          initialData: 'from initialData',
        }))

        ngOnInit(): void {
          seenInOnInit = [
            queryFn.calls.count(),
            this.cached.data(),
            this.seeded.data(),
          ]
        }
      }

      @Component({ imports: [Host], template: '<app-host [id]="1" />' })
      class Parent {}

      TestBed.createComponent(Parent).detectChanges()

      expect(seenInOnInit).toEqual([0, 'from cache', 'from initialData'])
      expect(queryFn).toHaveBeenCalledTimes(2)
    })

    it('keeps the previous query until change detection switches the key', () => {
      // As in TanStack's Angular adapter: the result follows a key change when
      // the effects run, not the moment the signal is set.
      const id = signal(1)
      const { fixture, result } = mount(() => ({
        queryKey: ['item', id()],
        queryFn: () => (id() === 1 ? of('v1') : new Subject<string>()),
      }))

      id.set(2)

      expect(result.data()).toBe('v1')
      expect(result.isSuccess()).toBe(true)

      fixture.detectChanges()

      expect(result.data()).toBeUndefined()
      expect(result.isPending()).toBe(true)
      expect(result.isFetching()).toBe(true)
    })

    it('may read the error of its own query once that has started', () => {
      const { queryFn, resolve, fail } = requests<string>()

      // Searches from three letters on, and not again after a failure.
      @Component({ template: '{{ found.data() }}' })
      class Search {
        readonly term = signal('')
        readonly found: QueryResult<string> = injectQuery(() => ({
          queryKey: ['search', this.term()],
          queryFn,
          retry: false,
          enabled:
            this.term().length > 2 &&
            !this.found.error() &&
            !this.found.errorUpdatedAt(),
        }))
      }

      const fixture = TestBed.createComponent(Search)
      const { term, found } = fixture.componentInstance

      fixture.detectChanges()
      term.set('milk')
      fixture.detectChanges()
      resolve('Buy milk')
      fixture.detectChanges()

      expect(fixture.nativeElement.textContent).toBe('Buy milk')

      found.refetch()
      fail(new Error('down'))
      fixture.detectChanges()

      expect(found.error()).toEqual(new Error('down'))
      expect(found.isEnabled()).toBe(false)
    })
  })

  describe('an options function that throws', () => {
    // A detail panel still alive during sign-out: its item disappears before
    // Angular destroys the view. Capture the id in queryFn so the request itself
    // remains valid even when the options callback can no longer read the item.
    function mountPanel(
      request: (id: number) => Observable<string>,
      options: Partial<QueryOptions<string>> = {},
    ) {
      @Component({ template: '' })
      class Panel {
        readonly item = signal<{ id: number } | null>({ id: 1 })
        readonly query = injectQuery(() => {
          const id = this.item()!.id

          return {
            queryKey: ['item', id],
            queryFn: () => request(id),
            retry: false,
            ...options,
          }
        })
      }

      const fixture = TestBed.createComponent(Panel)

      fixture.detectChanges()

      return fixture
    }

    it('keeps retrying the original request and shares the server error', fakeAsync(() => {
      const serverError = new Error('server unavailable')
      const request = jasmine
        .createSpy('request')
        .and.returnValue(throwError(() => serverError))
      const fixture = mountPanel(request, { retry: 2, retryDelay: 100 })
      const query = client.getQueryCache().get(['item', 1])!

      expect(request).toHaveBeenCalledTimes(1)
      expect(query.state().fetchFailureReason).toBe(serverError)

      // During the first wait, sign-out invalidates the component's options.
      fixture.componentInstance.item.set(null)
      tick(100)

      expect(request).toHaveBeenCalledTimes(2)
      expect(query.state().fetchFailureReason).toBe(serverError)

      tick(100)

      expect(request.calls.allArgs()).toEqual([[1], [1], [1]])
      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          fetchStatus: 'idle',
          fetchFailureCount: 3,
          fetchFailureReason: serverError,
          error: serverError,
        }),
      )
      expect(fixture.componentInstance.query.error()).toBe(serverError)
    }))

    it('shows the error of its query with a select too, while data() throws', () => {
      const fixture = mountPanel(() => throwError(() => new Error('down')), {
        select: (title) => title.toUpperCase(),
      })
      const { item, query } = fixture.componentInstance

      item.set(null)

      expect(() => query.data()).toThrow()
      expect(query.error()).toEqual(new Error('down'))
    })

    it('retries through another component still showing the key', fakeAsync(() => {
      const serverError = new Error('server unavailable')
      const request = jasmine
        .createSpy('request')
        .and.returnValue(throwError(() => serverError))
      const fixture = mountPanel(request, { retry: 2, retryDelay: 100 })
      const validRequest = jasmine
        .createSpy('validRequest')
        .and.returnValue(of('recovered'))
      const valid = mountHost(() =>
        injectQuery(() => ({
          queryKey: ['item', 1],
          queryFn: validRequest,
        })),
      )

      // Joining makes validRequest the fallback. Replace that fallback so
      // success must come from selecting the live observer, past the bad one.
      void client.fetchQuery(['item', 1], () => request(1))
      fixture.componentInstance.item.set(null)
      tick(100)

      expect(request).toHaveBeenCalledTimes(1)
      expect(validRequest).toHaveBeenCalledTimes(1)
      expect(valid.created.data()).toBe('recovered')
      expect(valid.created.error()).toBeNull()
      expect(valid.created.failureReason()).toBeNull()
    }))

    for (const method of ['invalidateQueries', 'refetchQueries'] as const) {
      it(`${method} skips the broken component and refetches other queries`, fakeAsync(() => {
        const request = jasmine.createSpy('request').and.returnValue(of('item'))
        const fixture = mountPanel(request)
        const otherRequest = jasmine
          .createSpy('otherRequest')
          .and.returnValue(of('other'))

        mountHost(() =>
          injectQuery(() => ({ queryKey: ['other'], queryFn: otherRequest })),
        )
        fixture.componentInstance.item.set(null)

        let completed = false

        expect(() => {
          void client[method]().then(() => {
            completed = true
          })
        }).not.toThrow()
        tick()

        expect(completed).toBe(true)
        expect(request).toHaveBeenCalledTimes(1)
        expect(otherRequest).toHaveBeenCalledTimes(2)
      }))

      it(`${method} uses another valid observer of the same key`, fakeAsync(() => {
        const request = jasmine.createSpy('request').and.returnValue(of('item'))
        const fixture = mountPanel(request)
        const validRequest = jasmine
          .createSpy('validRequest')
          .and.returnValue(of('fresh'))

        mountHost(() =>
          injectQuery(() => ({ queryKey: ['item', 1], queryFn: validRequest })),
        )
        validRequest.calls.reset()
        fixture.componentInstance.item.set(null)

        expect(() => {
          void client[method]()
        }).not.toThrow()
        tick()

        expect(request).toHaveBeenCalledTimes(1)
        expect(validRequest).toHaveBeenCalledTimes(1)
        expect(client.getQueryData(['item', 1])).toBe('fresh')
      }))
    }

    for (const [event, dispatch] of [
      ['focus', leaveAndComeBack],
      ['reconnect', goOfflineAndBack],
    ] as const) {
      it(`${event} skips the broken component, then refetches valid observers and other queries`, fakeAsync(() => {
        const request = jasmine.createSpy('request').and.returnValue(of('item'))
        const fixture = mountPanel(request)
        const otherRequest = jasmine
          .createSpy('otherRequest')
          .and.returnValue(of('other'))

        mountHost(() =>
          injectQuery(() => ({ queryKey: ['other'], queryFn: otherRequest })),
        )
        fixture.componentInstance.item.set(null)

        expect(dispatch).not.toThrow()
        // RxJS reports listener errors on a later task: dispatch alone cannot
        // prove that there was no uncaught error from the browser event.
        tick()

        expect(request).toHaveBeenCalledTimes(1)
        expect(otherRequest).toHaveBeenCalledTimes(2)

        const validRequest = jasmine
          .createSpy('validRequest')
          .and.returnValue(of('fresh'))

        mountHost(() =>
          injectQuery(() => ({ queryKey: ['item', 1], queryFn: validRequest })),
        )
        validRequest.calls.reset()

        expect(dispatch).not.toThrow()
        tick()

        expect(validRequest).toHaveBeenCalledTimes(1)
        expect(otherRequest).toHaveBeenCalledTimes(3)
        expect(client.getQueryData(['item', 1])).toBe('fresh')
      }))
    }

    it('skips polls while options throw and resumes when the item returns', fakeAsync(() => {
      const request = jasmine.createSpy('request').and.returnValue(of('item'))
      const fixture = mountPanel(request, { refetchInterval: 100 })

      fixture.componentInstance.item.set(null)

      expect(() => tick(300)).not.toThrow()
      expect(request).toHaveBeenCalledTimes(1)

      fixture.componentInstance.item.set({ id: 1 })
      tick(100)

      expect(request).toHaveBeenCalledTimes(2)

      fixture.destroy()
    }))

    it('throws their error from refetch(), and fetches nothing', () => {
      const request = jasmine.createSpy('request').and.returnValue(of('item'))
      const fixture = mountPanel(request)

      fixture.componentInstance.item.set(null)

      expect(() => fixture.componentInstance.query.refetch()).toThrowError(
        TypeError,
        /'id'/,
      )
      expect(request).toHaveBeenCalledTimes(1)
    })

    it('lets setQueryData write its key', () => {
      const fixture = mountPanel(() => of('item'))

      fixture.componentInstance.item.set(null)

      // Say another component's mutation saves the item meanwhile.
      expect(() => client.setQueryData(['item', 1], 'saved')).not.toThrow()
      expect(client.getQueryData(['item', 1])).toBe('saved')
    })

    it('lets setQueryData merge as the next component showing the key asks', () => {
      const panelShare = jasmine
        .createSpy('panelShare')
        .and.callFake(
          (_oldData: string | undefined, newData: string) => newData,
        )
      const otherShare = jasmine
        .createSpy('otherShare')
        .and.callFake(
          (_oldData: string | undefined, newData: string) => newData,
        )
      const fixture = mountPanel(() => of('item'), {
        structuralSharing: panelShare,
      })

      // Fresh for it, so it doesn't refetch: the cached data stays the one
      // the panel fetched.
      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['item', 1],
          queryFn: () => of('item'),
          staleTime: Infinity,
          structuralSharing: otherShare,
        })),
      )
      panelShare.calls.reset()
      fixture.componentInstance.item.set(null)
      client.setQueryData(['item', 1], 'saved')

      expect(otherShare).toHaveBeenCalledOnceWith('item', 'saved')
      expect(panelShare).not.toHaveBeenCalled()
    })

    it('lets setQueryData merge the way the data was fetched when no other component shows the key', () => {
      const panelShare = jasmine
        .createSpy('panelShare')
        .and.callFake(
          (_oldData: string | undefined, newData: string) => newData,
        )
      const fixture = mountPanel(() => of('item'), {
        structuralSharing: panelShare,
      })

      panelShare.calls.reset()
      fixture.componentInstance.item.set(null)
      client.setQueryData(['item', 1], 'saved')

      expect(panelShare).toHaveBeenCalledOnceWith('item', 'saved')
    })

    it('still skips disabled and changed-key observers alongside a broken one', fakeAsync(() => {
      const fixture = mountPanel(() => of('item'))
      const disabledRequest = jasmine
        .createSpy('disabledRequest')
        .and.returnValue(of('disabled'))
      const movedRequest = jasmine
        .createSpy('movedRequest')
        .and.returnValue(of('moved'))
      const id = signal(1)

      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['disabled'],
          queryFn: disabledRequest,
          enabled: false,
        })),
      )
      mountHost(() =>
        injectQuery(() => ({
          queryKey: ['moved', id()],
          queryFn: movedRequest,
        })),
      )
      fixture.componentInstance.item.set(null)
      id.set(2)

      // None of these background paths should reuse the old key's observer
      // before change detection switches it to the new key.
      void client.invalidateQueries()
      void client.refetchQueries()
      leaveAndComeBack()
      goOfflineAndBack()
      tick()

      expect(disabledRequest).not.toHaveBeenCalled()
      expect(movedRequest).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(['moved', 1])).toBe('moved')
      expect(client.getQueryData(['moved', 2])).toBeUndefined()
    }))

    it('still reports the component effect error through Angular ErrorHandler', fakeAsync(() => {
      const handleError = jasmine.createSpy('handleError')

      // Let Angular's scheduler run change detection and report its error.
      // Disable TestBed's extra rethrow so the handler's calls can be inspected.
      TestBed.resetTestingModule()
      TestBed.configureTestingModule({
        providers: [
          provideQueryClient(),
          { provide: ErrorHandler, useValue: { handleError } },
        ],
        rethrowApplicationErrors: false,
      })

      const fixture = mountPanel(() => of('item'))
      const currentClient = TestBed.inject(QueryClient)

      fixture.autoDetectChanges()
      fixture.componentInstance.item.set(null)

      expect(() => {
        void currentClient.invalidateQueries()
      }).not.toThrow()
      tick()

      expect(handleError).toHaveBeenCalledWith(jasmine.any(TypeError))
    }))
  })

  // Every response is a new object, as JSON parsing makes. Structural sharing
  // keeps what didn't change from the data the query already holds, so data()
  // keeps its reference when a refetch brings the same data, and nothing that
  // reads it runs again.
  describe('structural sharing', () => {
    type Row = { id: number; title: string; tags: string[] }

    // What the server returns: a fresh array of fresh rows on every call.
    const rows = (): Row[] => [
      { id: 1, title: 'a', tags: ['x'] },
      { id: 2, title: 'b', tags: ['y'] },
    ]

    // Mounts a component showing the query with an effect that reads data(),
    // as one rendering it or filling a form from it does. Returns what the
    // effect has read, one entry per run.
    function mountWithEffect<TData>(optionsFn: () => QueryOptions<TData>): {
      fixture: ComponentFixture<unknown>
      result: QueryResult<TData>
      reads: Array<TData | undefined>
    } {
      const reads: Array<TData | undefined> = []

      @Component({ template: '' })
      class Host {
        readonly result = injectQuery(optionsFn)

        constructor() {
          effect(() => {
            reads.push(this.result.data())
          })
        }
      }

      const fixture = TestBed.createComponent(Host)

      fixture.detectChanges()

      return { fixture, result: fixture.componentInstance.result, reads }
    }

    // Provides a client with these default query options.
    function provideDefaults(queries: DefaultQueryOptions): void {
      TestBed.resetTestingModule()
      TestBed.configureTestingModule({
        providers: [provideQueryClient(withDefaultOptions({ queries }))],
      })
      client = TestBed.inject(QueryClient)
    }

    it("keeps data() when a refetch brings the same data, so an effect reading it doesn't run again", () => {
      const { fixture, result, reads } = mountWithEffect(() => ({
        queryKey: ['rows'],
        queryFn: () => of(rows()),
      }))
      const first = result.data()
      const runs = reads.length

      result.refetch()
      fixture.detectChanges()

      expect(result.data()).toBe(first)
      expect(reads.length).toBe(runs)
    })

    it("keeps the parts of the data that didn't change", () => {
      let response = rows()
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn: () => of(response),
      }))
      const before = result.data()!

      response = rows()
      response[1] = { ...response[1], title: 'b2' }
      result.refetch()
      fixture.detectChanges()

      const after = result.data()!

      expect(after).not.toBe(before)
      expect(after[0]).toBe(before[0])
      expect(after[1]).not.toBe(before[1])
      expect(after[1].title).toBe('b2')
      expect(after[1].tags).toBe(before[1].tags)
    })

    it("doesn't overwrite an edit made in a form that an effect fills from data() when a poll brings the same data", fakeAsync(() => {
      const queryFn = jasmine
        .createSpy<() => Observable<Todo>>('queryFn')
        .and.callFake(() => of({ id: 1, title: 'Buy milk' }))
      const title = signal('')

      @Component({ template: '' })
      class Editor {
        readonly todo = injectQuery(() => ({
          queryKey: ['todo', 1],
          queryFn,
          refetchInterval: 1000,
        }))

        constructor() {
          // Fills the form field whenever the todo changes.
          effect(() => {
            const todo = this.todo.data()

            if (todo) title.set(todo.title)
          })
        }
      }

      const fixture = TestBed.createComponent(Editor)

      fixture.detectChanges()
      title.set('Buy oat milk')
      elapse(3000, fixture)

      expect(queryFn).toHaveBeenCalledTimes(4)
      expect(title()).toBe('Buy oat milk')

      fixture.destroy()
      flush()
    }))

    it('keeps data() when an invalidation refetch brings the same data', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(rows()))
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn,
      }))
      const first = result.data()

      client.invalidateQueries({ queryKey: ['rows'] })
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe(first)
    })

    it('keeps data() when a refetch on window focus brings the same data', () => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(rows()))
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn,
      }))
      const first = result.data()

      leaveAndComeBack()
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe(first)
    })

    it('keeps data() when the refetch an invalidation queued during the first load brings the same data', fakeAsync(() => {
      const load = new Subject<Row[]>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValues(load, of(rows()))
      const { result } = mount(() => ({ queryKey: ['rows'], queryFn }))
      const first = rows()

      client.invalidateQueries({ queryKey: ['rows'] })
      load.next(first)
      load.complete()
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe(first)
    }))

    it("keeps data() when the refetch a component's refetch() queued during the first load brings the same data", fakeAsync(() => {
      const load = new Subject<Row[]>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValues(load, of(rows()))
      const { result } = mount(() => ({ queryKey: ['rows'], queryFn }))
      const first = rows()

      result.refetch()
      load.next(first)
      load.complete()
      flushMicrotasks()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe(first)
    }))

    it('merges a response with the data the query holds when it lands, a write made during the fetch included', () => {
      const server = requests<Row[]>()
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn: server.queryFn,
      }))

      server.resolve(rows())
      result.refetch()

      // An optimistic write while the refetch is in flight, which the
      // response then confirms.
      const added = (): Row => ({ id: 3, title: 'c', tags: [] })

      client.setQueryData<Row[]>(['rows'], (current = []) => [
        ...current,
        added(),
      ])

      const optimistic = client.getQueryData<Row[]>(['rows'])

      server.resolve([...rows(), added()])
      fixture.detectChanges()

      expect(result.data()).toBe(optimistic)
    })

    it('merges with a structuralSharing function, which gets the cached data and the response', () => {
      const calls: Array<[Row[] | undefined, Row[]]> = []
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn: () => of(rows()),
        // Its parameters are typed from queryFn.
        structuralSharing: (oldData, newData) => {
          calls.push([oldData, newData])

          return newData
        },
      }))
      const first = result.data()

      result.refetch()
      fixture.detectChanges()

      expect(calls.length).toBe(2)
      expect(calls[0][0]).toBeUndefined()
      expect(calls[1][0]).toBe(first)
      // What the function returns is stored, though the data is the same.
      expect(result.data()).toBe(calls[1][1])
    })

    it('fails the fetch when the structuralSharing function throws, and keeps the data', fakeAsync(() => {
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => of(rows()))
      const error = new Error('cannot merge')
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn,
        retry: 3,
        retryDelay: 10,
        structuralSharing: (oldData, newData) => {
          if (oldData) throw error

          return newData
        },
      }))
      const first = result.data()

      result.refetch()
      tick(100)
      fixture.detectChanges()

      expect(result.status()).toBe('error')
      expect(result.error()).toBe(error)
      expect(result.isFetching()).toBe(false)
      expect(result.data()).toBe(first)
      // The response arrived; merging it isn't retried.
      expect(queryFn).toHaveBeenCalledTimes(2)
    }))

    it('gives every response a new reference with structuralSharing: false', () => {
      const { fixture, result } = mount(() => ({
        queryKey: ['rows'],
        queryFn: () => of(rows()),
        structuralSharing: false,
      }))
      const first = result.data()

      result.refetch()
      fixture.detectChanges()

      expect(result.data()).not.toBe(first)
      expect(result.data()).toEqual(first)
    })

    it("doesn't pass initialData to a structuralSharing function", () => {
      const structuralSharing = jasmine
        .createSpy('structuralSharing')
        .and.callFake((_oldData: Row[] | undefined, newData: Row[]) => newData)

      mount(() => ({
        queryKey: ['rows'],
        queryFn: () => of(rows()),
        initialData: rows(),
        staleTime: Infinity,
        structuralSharing,
      }))

      expect(structuralSharing).not.toHaveBeenCalled()
    })

    describe('with default options', () => {
      it('gives every response a new reference with a default of false', () => {
        provideDefaults({ structuralSharing: false })

        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
        }))
        const first = result.data()

        result.refetch()
        fixture.detectChanges()

        expect(result.data()).not.toBe(first)
      })

      it('lets a query set structuralSharing: true over a default of false', () => {
        provideDefaults({ structuralSharing: false })

        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: true,
        }))
        const first = result.data()

        result.refetch()
        fixture.detectChanges()

        expect(result.data()).toBe(first)
      })
    })

    // setQueryData has no options of its own: it merges as the query showing
    // the key says; with none showing it, the way the data the query holds
    // was fetched; or by the default if it never was.
    describe('setQueryData', () => {
      it("keeps data() when it writes the same data, so an effect reading it doesn't run again", () => {
        const { fixture, result, reads } = mountWithEffect(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          staleTime: Infinity,
        }))
        const first = result.data()
        const runs = reads.length

        // e.g. a save whose response repeats what the cache holds
        client.setQueryData(['rows'], rows())
        fixture.detectChanges()

        expect(result.data()).toBe(first)
        expect(reads.length).toBe(runs)
      })

      it('keeps the data of a key nothing has fetched yet when it writes the same data', () => {
        // e.g. seeding a detail query from a row of a list
        client.setQueryData(['row', 1], rows()[0])

        const first = client.getQueryData(['row', 1])

        client.setQueryData(['row', 1], rows()[0])

        expect(client.getQueryData(['row', 1])).toBe(first)
      })

      it('follows structuralSharing: false of the query showing the key', () => {
        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
        }))
        const first = result.data()

        client.setQueryData(['rows'], rows())
        fixture.detectChanges()

        expect(result.data()).not.toBe(first)
      })

      it('follows the first of two components showing the key', () => {
        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
        }))

        // A second one merges by default, and is fresh so it doesn't refetch.
        mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          staleTime: Infinity,
        }))

        const first = result.data()

        client.setQueryData(['rows'], rows())
        fixture.detectChanges()

        expect(result.data()).not.toBe(first)
      })

      it('follows structuralSharing: false of the query once the component showing it is gone', () => {
        const { fixture } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
        }))
        const first = client.getQueryData(['rows'])

        fixture.destroy()
        client.setQueryData(['rows'], rows())

        expect(client.getQueryData(['rows'])).not.toBe(first)
      })

      it('follows structuralSharing: false of the query while it is disabled', () => {
        const editing = signal(false)
        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
          enabled: !editing(),
        }))
        const first = result.data()

        editing.set(true)
        fixture.detectChanges()
        client.setQueryData(['rows'], rows())
        fixture.detectChanges()

        expect(result.data()).not.toBe(first)
      })

      it("follows structuralSharing: false of a query showing the key though it hasn't fetched it", () => {
        // e.g. a key only a socket fills, through setQueryData
        mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
          enabled: false,
        }))

        client.setQueryData(['rows'], rows())

        const first = client.getQueryData(['rows'])

        client.setQueryData(['rows'], rows())

        expect(client.getQueryData(['rows'])).not.toBe(first)
      })

      it('keeps following the query showing the key after a prefetch without the option', () => {
        const { fixture, result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
        }))

        client.fetchQuery(['rows'], () => of(rows()), { staleTime: 0 })

        const first = result.data()

        client.setQueryData(['rows'], rows())
        fixture.detectChanges()

        expect(result.data()).not.toBe(first)
      })

      it('keeps following the fetch the data came from when a later fetch fails', () => {
        const { fixture } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: false,
        }))

        fixture.destroy()
        // A prefetch without the option fails: the data the query holds is
        // still the one fetched with false.
        client.fetchQuery(
          ['rows'],
          () => throwError(() => new Error('offline')),
          {
            staleTime: 0,
            retry: false,
          },
        )

        const first = client.getQueryData(['rows'])

        client.setQueryData(['rows'], rows())

        expect(client.getQueryData(['rows'])).not.toBe(first)
      })

      it('throws to its caller when the structuralSharing function throws, and keeps the data', () => {
        const error = new Error('cannot merge')
        const { result } = mount(() => ({
          queryKey: ['rows'],
          queryFn: () => of(rows()),
          structuralSharing: (oldData, newData) => {
            if (oldData) throw error

            return newData
          },
        }))
        const first = result.data()

        expect(() => client.setQueryData(['rows'], rows())).toThrow(error)
        expect(result.data()).toBe(first)
      })

      it('follows a default of false for a key nothing has fetched yet', () => {
        provideDefaults({ structuralSharing: false })

        client.setQueryData(['row', 1], rows()[0])

        const first = client.getQueryData(['row', 1])

        client.setQueryData(['row', 1], rows()[0])

        expect(client.getQueryData(['row', 1])).not.toBe(first)
      })
    })
  })

  // What a component makes of the query's data for itself: the cache holds the
  // data as queryFn gave it.
  describe('select', () => {
    type Row = Todo & { done: boolean }

    // What the server returns: a fresh array of fresh rows on every call.
    const rows = (): Row[] => [
      { id: 1, title: 'Buy milk', done: false },
      { id: 2, title: 'Call Bob', done: true },
    ]
    const count = (todos: Row[]): number => todos.length

    // The title of the todo a component shows. It throws when the list
    // doesn't have it, as reading a field that isn't there does.
    const titleOf =
      (id: Signal<number>) =>
      (todos: Row[]): string => {
        const todo = todos.find((todo) => todo.id === id())

        if (!todo) throw new Error(`no todo ${id()}`)

        return todo.title
      }

    it('gives each component what its own select makes of the data, which they share', () => {
      const { queryFn, resolve } = requests<Row[]>()
      const list = mount(() => ({ queryKey: ['todos'], queryFn }))
      const total = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        select: count,
      }))
      const title = mount(
        (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
        2,
      )
      const response = rows()

      resolve(response)

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(list.result.data()).toBe(response)
      expect(total.result.data()).toBe(2)
      expect(title.result.data()).toBe('Call Bob')
      expect(client.getQueryData(['todos'])).toBe(response)
    })

    it('gives what it makes of the data that the cache already holds', () => {
      const { queryFn } = requests<Row[]>()

      client.setQueryData(['todos'], rows())

      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        select: count,
        staleTime: Infinity,
      }))

      expect(result.data()).toBe(2)
      expect(queryFn).not.toHaveBeenCalled()
    })

    it('resolves refetch() with what it gives', fakeAsync(() => {
      const { queryFn, resolve } = requests<Row[]>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        select: count,
      }))

      resolve(rows())

      const refetched = settled(result.refetch())

      resolve([...rows(), { id: 3, title: 'Pay rent', done: false }])
      flushMicrotasks()

      expect(refetched.value).toEqual({ data: 3, error: null })
    }))

    it('counts as a success when it gives undefined', () => {
      const { result } = mount(
        (id) => ({
          queryKey: ['todos'],
          queryFn: () => of(rows()),
          select: (todos: Row[]) => todos.find((todo) => todo.id === id()),
        }),
        3,
      )

      expect(result.data()).toBeUndefined()
      expect(result.status()).toBe('success')
      expect(result.isLoading()).toBe(false)
    })

    it('gets null, which is data too', () => {
      const { result } = mount(() => ({
        queryKey: ['user'],
        queryFn: () => of<{ name: string } | null>(null),
        select: (user) => user?.name ?? 'Guest',
      }))

      expect(result.data()).toBe('Guest')
    })

    it('may give null, which data() shows as such', () => {
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn: () => of(rows()),
        select: (todos: Row[]) => todos.find((todo) => todo.id === 3) ?? null,
      }))

      expect(result.data()).toBeNull()
      expect(result.isSuccess()).toBe(true)
    })

    describe('runs', () => {
      it('once the data is there, and not again while neither the data nor the function changes', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const select = jasmine.createSpy('select').and.callFake(count)
        const { fixture, result, value } = mount(
          (staleTime) => ({
            queryKey: ['todos'],
            queryFn,
            select,
            staleTime: staleTime(),
          }),
          0,
        )

        expect(result.data()).toBeUndefined()
        expect(select).not.toHaveBeenCalled()

        resolve(rows())

        expect(result.data()).toBe(2)

        // Other options with the same function.
        value.set(1000)
        fixture.detectChanges()

        expect(result.data()).toBe(2)

        // A refetch that brings the same data.
        result.refetch()

        expect(result.isFetching()).toBe(true)
        expect(result.data()).toBe(2)

        resolve(rows())

        expect(result.isFetching()).toBe(false)
        expect(result.data()).toBe(2)
        expect(select).toHaveBeenCalledTimes(1)
      })

      it('again when a signal it reads changes, without a request', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { fixture, result, value } = mount(
          (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
          1,
        )

        resolve(rows())

        expect(result.data()).toBe('Buy milk')

        value.set(2)
        fixture.detectChanges()

        expect(result.data()).toBe('Call Bob')
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      it('again when the options give another function, without a request', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { fixture, result, value } = mount((done) => {
          const shown = done()

          return {
            queryKey: ['todos'],
            queryFn,
            select: (todos: Row[]) =>
              todos
                .filter((todo) => todo.done === shown)
                .map((todo) => todo.title),
          }
        }, false)

        resolve(rows())

        expect(result.data()).toEqual(['Buy milk'])

        value.set(true)
        fixture.detectChanges()

        expect(result.data()).toEqual(['Call Bob'])
        expect(queryFn).toHaveBeenCalledTimes(1)
      })

      // The options are those of the next key then, and the data is still that
      // of the one before.
      it('not between a key change and change detection: what it gave before stays', () => {
        const id = signal(1)
        const seen: Array<[number, number]> = []
        const { fixture, result } = mount(() => ({
          queryKey: ['todo', id()],
          queryFn: () => of(rows()[id() - 1]),
          select: (todo: Row) => {
            seen.push([id(), todo.id])

            return `${id()}. ${todo.title}`
          },
        }))

        expect(result.data()).toBe('1. Buy milk')

        id.set(2)

        expect(result.data()).toBe('1. Buy milk')

        fixture.detectChanges()

        expect(result.data()).toBe('2. Call Bob')
        expect(seen).toEqual([
          [1, 1],
          [2, 2],
        ])
      })

      it('not between the two for a result first read there either, which is pending until then', () => {
        const id = signal(1)
        const select = jasmine
          .createSpy('select')
          .and.callFake((todo: Row) => todo.title)
        const { fixture, result } = mount(() => ({
          queryKey: ['todo', id()],
          queryFn: () => of(rows()[id() - 1]),
          select,
        }))

        id.set(2)

        expect(result.isPending()).toBe(true)
        expect(result.data()).toBeUndefined()
        expect(select).not.toHaveBeenCalled()

        fixture.detectChanges()

        expect(result.isPending()).toBe(false)
        expect(result.data()).toBe('Call Bob')
      })
    })

    describe('structural sharing', () => {
      it('keeps data() when the data changed and what it gives did not', () => {
        let response = rows()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of(response),
          select: (todos: Row[]) => todos.filter((todo) => !todo.done),
        }))
        const open = result.data()

        expect(open).toEqual([rows()[0]])

        // The todo that's done, which it leaves out, has a new title.
        response = [rows()[0], { ...rows()[1], title: 'Call Rob' }]
        result.refetch()

        expect(client.getQueryData(['todos'])).toEqual(response)
        expect(result.data()).toBe(open)
      })

      it("keeps the parts of what it gives that didn't change", () => {
        let response = rows()
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of(response),
          select: (todos: Row[]) =>
            todos.map(({ id, title }) => ({ id, label: title.toUpperCase() })),
        }))
        const before = result.data()!

        response = [rows()[0], { ...rows()[1], title: 'Call Rob' }]
        result.refetch()

        const after = result.data()!

        expect(after).toEqual([
          { id: 1, label: 'BUY MILK' },
          { id: 2, label: 'CALL ROB' },
        ])
        expect(after[0]).toBe(before[0])
      })

      it('keeps data() when what it gives for the next key is the same', () => {
        const { queryFn } = requests<Row[]>()

        client.setQueryData(['todos', 1], rows())
        client.setQueryData(['todos', 2], rows())

        const { fixture, result, value } = mount(
          (list) => ({
            queryKey: ['todos', list()],
            queryFn,
            staleTime: Infinity,
            select: (todos: Row[]) => todos.map((todo) => todo.title),
          }),
          1,
        )
        const before = result.data()

        value.set(2)
        fixture.detectChanges()

        expect(before).toEqual(['Buy milk', 'Call Bob'])
        expect(result.data()).toBe(before)
      })

      it('keeps data() with a structuralSharing function too, which merges only the data', () => {
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of(rows()),
          select: (todos: Row[]) => todos.map((todo) => todo.title),
          structuralSharing: (_, newData) => newData,
        }))
        const before = result.data()

        result.refetch()

        expect(before).toEqual(['Buy milk', 'Call Bob'])
        expect(result.data()).toBe(before)
      })

      it('is off for what it gives too with structuralSharing: false', () => {
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of(rows()),
          select: (todos: Row[]) => todos.map((todo) => todo.title),
          structuralSharing: false,
        }))
        const before = result.data()

        result.refetch()

        expect(result.data()).toEqual(['Buy milk', 'Call Bob'])
        expect(result.data()).not.toBe(before)
      })

      it('passes a structuralSharing function the data, not what select gives', () => {
        const calls: unknown[][] = []
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of(rows()),
          select: count,
          structuralSharing: (oldData, newData) => {
            calls.push([oldData, newData])

            return newData
          },
        }))

        expect(result.data()).toBe(2)

        result.refetch()

        expect(result.data()).toBe(2)
        expect(calls).toEqual([
          [undefined, rows()],
          [rows(), rows()],
        ])
      })
    })

    it('gives what it makes of initialData until the response is in', () => {
      const { queryFn, resolve } = requests<Row[]>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        initialData: rows(),
        select: count,
      }))

      expect(result.isSuccess()).toBe(true)
      expect(result.data()).toBe(2)

      resolve([])

      expect(result.data()).toBe(0)
    })

    it('gives what it makes of placeholderData while the query loads', () => {
      const { queryFn, resolve } = requests<Row[]>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        placeholderData: rows(),
        select: count,
      }))

      expect(result.isPlaceholderData()).toBe(true)
      expect(result.data()).toBe(2)

      resolve([])

      expect(result.isPlaceholderData()).toBe(false)
      expect(result.data()).toBe(0)
    })

    it('gives what it makes of the page before, which keepPreviousData keeps while the next one loads', () => {
      const { queryFn, resolve } = requests<Row[]>()
      const { fixture, result, value } = mount(
        (page) => ({
          queryKey: ['todos', page()],
          queryFn,
          placeholderData: keepPreviousData,
          select: (todos: Row[]) => todos.map((todo) => todo.title),
        }),
        1,
      )

      resolve(rows())
      value.set(2)
      fixture.detectChanges()

      expect(result.isPlaceholderData()).toBe(true)
      expect(result.data()).toEqual(['Buy milk', 'Call Bob'])

      resolve([{ id: 3, title: 'Pay rent', done: false }])

      expect(result.isPlaceholderData()).toBe(false)
      expect(result.data()).toEqual(['Pay rent'])
    })

    it('keeps what it gave when a refetch fails', () => {
      const { queryFn, resolve, fail } = requests<Row[]>()
      const { result } = mount(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
        select: count,
      }))

      resolve(rows())
      result.refetch()
      fail(new Error('down'))

      expect(result.error()).toEqual(new Error('down'))
      expect(result.isRefetchError()).toBe(true)
      expect(result.data()).toBe(2)
    })

    describe('that throws', () => {
      it('is the error of its component, while the query and the other components have the data', fakeAsync(() => {
        const { queryFn, resolve } = requests<Row[]>()
        const list = mount(() => ({ queryKey: ['todos'], queryFn }))
        const { result } = mount(
          (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
          3,
        )

        tick(100)
        resolve(rows())

        expect(result.status()).toBe('error')
        expect(result.isSuccess()).toBe(false)
        expect(result.error()).toEqual(new Error('no todo 3'))
        expect(result.errorUpdatedAt()).toBe(Date.now())
        expect(result.isLoadingError()).toBe(true)
        expect(result.data()).toBeUndefined()
        // The fetch itself didn't fail.
        expect(result.failureCount()).toBe(0)
        expect(result.errorUpdateCount()).toBe(0)
        expect(list.result.isSuccess()).toBe(true)
        expect(list.result.data()).toEqual(rows())
        expect(client.getQueryState(['todos'])?.status).toBe('success')
      }))

      it('keeps the last value it gave, and recovers with the next data it takes', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { result } = mount(
          (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
          2,
        )

        resolve(rows())

        expect(result.data()).toBe('Call Bob')

        // Todo 2 is gone from the list, then it's there again.
        result.refetch()
        resolve([rows()[0]])

        expect(result.error()).toEqual(new Error('no todo 2'))
        expect(result.isRefetchError()).toBe(true)
        expect(result.data()).toBe('Call Bob')

        result.refetch()
        resolve(rows())

        expect(result.isSuccess()).toBe(true)
        expect(result.error()).toBeNull()
        expect(result.data()).toBe('Call Bob')
      })

      it('shows its error to a read before the first effect run', () => {
        client.setQueryData(['todos'], rows())

        @Component({ template: '' })
        class Host {
          readonly title = injectQuery(() => ({
            queryKey: ['todos'],
            queryFn: () => of(rows()),
            select: titleOf(signal(3)),
          }))
        }

        const { title } = TestBed.createComponent(Host).componentInstance

        expect(title.error()).toEqual(new Error('no todo 3'))
      })

      it('shows its error for as long as the options have it', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const select = titleOf(signal(3))
        const { fixture, result, value } = mount(
          (selects) => ({
            queryKey: ['todos'],
            queryFn,
            select: selects() ? select : undefined,
          }),
          false,
        )

        resolve(rows())

        expect(result.error()).toBeNull()

        value.set(true)
        fixture.detectChanges()

        expect(result.error()).toEqual(new Error('no todo 3'))

        value.set(false)
        fixture.detectChanges()

        expect(result.error()).toBeNull()
      })

      it('recovers when a signal it reads changes', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { fixture, result, value } = mount(
          (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
          3,
        )

        resolve(rows())

        expect(result.isError()).toBe(true)

        value.set(1)
        fixture.detectChanges()

        expect(result.error()).toBeNull()
        expect(result.data()).toBe('Buy milk')
      })

      it("shows its own error when a refetch has failed too, not the refetch's", () => {
        const { queryFn, resolve, fail } = requests<Row[]>()
        const { result } = mount(
          (id) => ({
            queryKey: ['todos'],
            queryFn,
            retry: false,
            select: titleOf(id),
          }),
          3,
        )

        resolve(rows())
        result.refetch()
        fail(new Error('down'))

        expect(client.getQueryState(['todos'])?.error).toEqual(
          new Error('down'),
        )
        expect(result.error()).toEqual(new Error('no todo 3'))
      })

      it('on placeholderData leaves no placeholder to show, and recovers with the data', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { result } = mount(
          (id) => ({
            queryKey: ['todos'],
            queryFn,
            placeholderData: [],
            select: titleOf(id),
          }),
          2,
        )

        expect(result.error()).toEqual(new Error('no todo 2'))
        expect(result.isPlaceholderData()).toBe(false)
        expect(result.data()).toBeUndefined()

        resolve(rows())

        expect(result.error()).toBeNull()
        expect(result.data()).toBe('Call Bob')
      })

      it("doesn't leave the value it gave for placeholderData", () => {
        const { queryFn, resolve } = requests<Row[]>()
        const { result } = mount(
          (id) => ({
            queryKey: ['todos'],
            queryFn,
            placeholderData: rows(),
            select: titleOf(id),
          }),
          2,
        )

        expect(result.data()).toBe('Call Bob')

        // The server doesn't have todo 2.
        resolve([rows()[0]])

        expect(result.error()).toEqual(new Error('no todo 2'))
        expect(result.data()).toBeUndefined()
      })

      it('keeps the last value it gave when the query before had the very same data', () => {
        const { queryFn, resolve } = requests<Row[]>()
        const none: Row[] = []
        // One function for every list, as one written outside the options is:
        // for the same data it doesn't run again.
        const theOnly = (todos: Row[]): string => {
          if (todos.length > 1) throw new Error('more than one')

          return todos[0]?.title ?? 'none'
        }
        const { fixture, result, value } = mount(
          (list) => ({
            queryKey: ['todos', list()],
            queryFn,
            initialData: none,
            select: theOnly,
          }),
          1,
        )

        expect(result.data()).toBe('none')

        value.set(2)
        fixture.detectChanges()

        expect(result.data()).toBe('none')

        resolve(rows())

        expect(result.error()).toEqual(new Error('more than one'))
        expect(result.data()).toBe('none')
      })

      it("doesn't leave the value it gave for another query", () => {
        const { queryFn } = requests<Row[]>()

        client.setQueryData(['todos', 1], rows())
        client.setQueryData(['todos', 2], [])

        const { fixture, result, value } = mount(
          (list) => ({
            queryKey: ['todos', list()],
            queryFn,
            staleTime: Infinity,
            select: (todos: Row[]) => {
              if (!todos.length) throw new Error('no todos')

              return todos[0].title
            },
          }),
          1,
        )

        expect(result.data()).toBe('Buy milk')

        value.set(2)
        fixture.detectChanges()

        expect(result.error()).toEqual(new Error('no todos'))
        expect(result.data()).toBeUndefined()
      })

      it('resolves refetch() with its error and the last value it gave', fakeAsync(() => {
        const { queryFn, resolve } = requests<Row[]>()
        const { result } = mount(
          (id) => ({ queryKey: ['todos'], queryFn, select: titleOf(id) }),
          2,
        )

        resolve(rows())

        expect(result.data()).toBe('Call Bob')

        const refetched = settled(result.refetch())

        resolve([rows()[0]])
        flushMicrotasks()

        expect(refetched.value).toEqual({
          data: 'Call Bob',
          error: new Error('no todo 2'),
        })
      }))
    })
  })

  // An unused query stays in the cache for gcTime, then it's removed. A query
  // is in use while a component shows it or a fetch of it is in flight. The
  // Caching docs page states these, so a change here goes there too.
  describe('garbage collection', () => {
    it('removes a query gcTime after the last component showing it is gone', fakeAsync(() => {
      const { fixture } = mount(() => ({
        queryKey: ['todos'],
        queryFn: () => of('v1'),
        gcTime: 60_000,
      }))

      fixture.destroy()

      tick(59_999)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('keeps a query while a component shows it, however long', fakeAsync(() => {
      mount(() => ({
        queryKey: ['todos'],
        queryFn: () => of('v1'),
        gcTime: 1000,
      }))

      tick(60 * 60_000)

      expect(client.getQueryData(['todos'])).toBe('v1')
    }))

    it('keeps a query with gcTime Infinity, or one no timer can hold, once the last component showing it is gone', async () => {
      // A browser runs a timer it can't hold at once, as if its delay were 0.
      // fakeAsync doesn't mimic the browser here, hence real timers.
      const gcTimes = [Infinity, 2 ** 31]
      const fixtures = gcTimes.map(
        (gcTime) =>
          mount(() => ({
            queryKey: ['todos', String(gcTime)],
            queryFn: () => of('v1'),
            gcTime,
          })).fixture,
      )

      fixtures.forEach((fixture) => fixture.destroy())
      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(client.getQueryData(['todos', 'Infinity'])).toBe('v1')
      expect(client.getQueryData(['todos', String(2 ** 31)])).toBe('v1')
    })

    it('keeps a query for the longest gcTime of the components showing it, whichever came last', fakeAsync(() => {
      const show = (key: string, gcTime: number): ComponentFixture<unknown> =>
        mount(() => ({ queryKey: [key], queryFn: () => of('v1'), gcTime }))
          .fixture
      const fixtures = [
        show('longer first', 10 * 60_000),
        show('longer first', 1000),
        show('shorter first', 1000),
        show('shorter first', 10 * 60_000),
      ]

      fixtures.forEach((fixture) => fixture.destroy())

      tick(10 * 60_000 - 1)
      expect(client.getQueryData(['longer first'])).toBe('v1')
      expect(client.getQueryData(['shorter first'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['longer first'])).toBeUndefined()
      expect(client.getQueryData(['shorter first'])).toBeUndefined()
    }))

    it('keeps the longest gcTime a component asked for after that component is gone', fakeAsync(() => {
      const show = (gcTime: number): void =>
        mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of('v1'),
          gcTime,
        })).fixture.destroy()

      show(10 * 60_000)
      show(1000)

      tick(10 * 60_000 - 1)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('keeps a prefetched query for the default gcTime at least, whatever shorter one a component showing it asks for', fakeAsync(() => {
      const show = (id: number): ComponentFixture<unknown> =>
        mount(() => ({
          queryKey: ['todo', id],
          queryFn: () => of(`todo ${id}`),
          gcTime: 1000,
        })).fixture

      // Todo 1 is prefetched before a component shows it, todo 2 while one
      // does.
      client.fetchQuery(['todo', 1], () => of('todo 1'))

      const fixtures = [show(1), show(2)]

      client.fetchQuery(['todo', 2], () => of('todo 2'))
      fixtures.forEach((fixture) => fixture.destroy())

      tick(5 * 60_000 - 1)
      expect(client.getQueryData(['todo', 1])).toBe('todo 1')
      expect(client.getQueryData(['todo', 2])).toBe('todo 2')

      tick(1)
      expect(client.getQueryData(['todo', 1])).toBeUndefined()
      expect(client.getQueryData(['todo', 2])).toBeUndefined()
    }))

    it("doesn't remove a query while a prefetch of it is in flight", fakeAsync(() => {
      const response = new Subject<string>()
      const { fixture } = mount(() => ({
        queryKey: ['todo', 1],
        queryFn: () => of('v1'),
      }))

      // The user leaves the page, and hovers a link back to it just before
      // the query would be removed.
      fixture.destroy()
      tick(5 * 60_000 - 100)
      client.fetchQuery(['todo', 1], () => response)
      tick(100)

      response.next('v2')
      response.complete()

      expect(client.getQueryData(['todo', 1])).toBe('v2')
    }))

    it('removes a query gcTime after the response of a request its component left lands', fakeAsync(() => {
      const { queryFn, requests } = promiseRequests<string>()

      mount(() => ({
        queryKey: ['todos'],
        queryFn,
        gcTime: 1000,
      })).fixture.destroy()
      tick(500)
      requests[0].resolve('a')
      flushMicrotasks()

      tick(999)
      expect(client.getQueryData(['todos'])).toBe('a')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('removes a query its component created but was gone before showing', fakeAsync(() => {
      @Component({ template: '' })
      class TodoCount {
        readonly todos = injectQuery(() => ({
          queryKey: ['todos'],
          queryFn: () => of(['a']),
        }))

        // Read while the component is being constructed, which creates the
        // query before any change detection.
        readonly initial = this.todos.data()
      }

      TestBed.createComponent(TodoCount).destroy()

      tick(5 * 60_000 - 1)
      expect(client.getQueryCache().get(['todos'])).toBeDefined()

      tick(1)
      expect(client.getQueryCache().get(['todos'])).toBeUndefined()
    }))

    // The cache lives as long as the app that renders the request.
    describe('on the server', () => {
      beforeEach(() =>
        reprovide(provideQueryClient(), {
          provide: PLATFORM_ID,
          useValue: 'server',
        }),
      )

      it('keeps a query once the last component showing it is gone, whatever its gcTime', fakeAsync(() => {
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of('v1'),
          gcTime: 1000,
        }))

        fixture.destroy()
        tick(60 * 60_000)

        expect(client.getQueryData(['todos'])).toBe('v1')
      }))

      it('leaves no timer behind that would hold up a server render', () => {
        @Component({ template: '' })
        class TodoPage {
          constructor() {
            client.setQueryData(['user'], 'Ann')
            client.fetchQuery(['todos'], () => of(['a']))
          }
        }

        TestBed.createComponent(TodoPage).detectChanges()

        // With zone.js, a server render writes out the page only once no
        // timer is pending.
        expect(TestBed.inject(NgZone).hasPendingMacrotasks).toBe(false)
      })
    })
  })

  // Angular waits for the app to be stable, with nothing pending, before it
  // sends a server render and before whenStable() resolves in a test. A query
  // keeps the app busy while it fetches, whatever its queryFn gets the data
  // with: from the moment the fetch starts until its outcome is in the query.
  // Without zone.js here, unless a spec says otherwise: zone.js also holds the
  // app for a timer set in the Angular zone, which 'with zone.js' covers.
  describe('app stability', () => {
    beforeEach(() =>
      reprovide(provideZonelessChangeDetection(), provideQueryClient()),
    )

    it('keeps the app busy while the first fetch is in flight, and lets it settle once the data is in', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      expect(appIsStable()).toBe(false)

      resolve('v1')

      expect(appIsStable()).toBe(true)
      expect(result.data()).toBe('v1')
    }))

    it('lets whenStable() resolve once the data is on screen', async () => {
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

      const fixture = TestBed.createComponent(TodoList)

      setTimeout(() => response.resolve('Buy milk'), 20)
      await fixture.whenStable()

      expect(fixture.nativeElement.textContent.trim()).toBe('Buy milk')
    })

    it('lets the app settle once a failed fetch shows its error', fakeAsync(() => {
      const error = new Error('down')
      const { queryFn, fail } = requests<string>()
      const { result } = mount<string>(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      expect(appIsStable()).toBe(false)

      fail(error)

      expect(appIsStable()).toBe(true)
      expect(result.error()).toBe(error)
    }))

    it('keeps the app busy through the retries, the waits between them included', fakeAsync(() => {
      const { queryFn, fail } = requests<string>()
      const { result } = mount<string>(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: 2,
        retryDelay: 100,
      }))

      fail(new Error('down'))
      tick(99)
      expect(appIsStable()).toBe(false)

      tick(1)
      fail(new Error('down'))
      tick(99)
      expect(appIsStable()).toBe(false)

      tick(1)
      fail(new Error('down'))

      expect(appIsStable()).toBe(true)
      expect(result.isError()).toBe(true)
      expect(queryFn).toHaveBeenCalledTimes(3)
    }))

    it('lets the app settle when the fetch is cancelled', fakeAsync(() => {
      const { queryFn } = requests<string>()

      mount(() => ({ queryKey: ['todos'], queryFn }))
      expect(appIsStable()).toBe(false)

      client.cancelQueries({ queryKey: ['todos'] })

      expect(appIsStable()).toBe(true)
    }))

    it('lets the app settle when the query is removed mid-fetch', fakeAsync(() => {
      const { queryFn } = requests<string>()

      mount(() => ({ queryKey: ['todos'], queryFn }))
      expect(appIsStable()).toBe(false)

      client.removeQueries({ queryKey: ['todos'] })

      expect(appIsStable()).toBe(true)
    }))

    it('keeps the app busy until a refetch that replaced the fetch in flight lands', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()

      client.setQueryData(['todos'], 'v1')
      mount(() => ({ queryKey: ['todos'], queryFn }))
      // The refetch of the cached data is dropped for a new one, and never
      // answered.
      client.invalidateQueries({ queryKey: ['todos'] })

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(appIsStable()).toBe(false)

      resolve('v2')

      expect(appIsStable()).toBe(true)
    }))

    // A refetch of data already on screen, as an invalidation, the user
    // coming back to the tab or a poll makes one.
    it('keeps the app busy while data on screen is refetched, and lets it settle once the new data is in', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      resolve('v1')
      expect(appIsStable()).toBe(true)

      result.refetch()
      expect(appIsStable()).toBe(false)

      resolve('v2')

      expect(appIsStable()).toBe(true)
      expect(result.data()).toBe('v2')
    }))

    it('lets the app settle once a failed refetch shows its error, the data kept', fakeAsync(() => {
      const error = new Error('down')
      const { queryFn, resolve, fail } = requests<string>()
      const { result } = mount<string>(() => ({
        queryKey: ['todos'],
        queryFn,
        retry: false,
      }))

      resolve('v1')
      result.refetch()
      expect(appIsStable()).toBe(false)

      fail(error)

      expect(appIsStable()).toBe(true)
      expect(result.error()).toBe(error)
      expect(result.data()).toBe('v1')
    }))

    it('lets the app settle when a refetch of data on screen is cancelled', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      resolve('v1')
      result.refetch()
      expect(appIsStable()).toBe(false)

      client.cancelQueries({ queryKey: ['todos'] })

      expect(appIsStable()).toBe(true)
      expect(result.data()).toBe('v1')
    }))

    it('keeps the app busy once for several components on one key, until their shared fetch lands', fakeAsync(() => {
      const { queryFn, resolve } = requests<string>()
      const { results } = mountMany(3, () => ({ queryKey: ['todos'], queryFn }))

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(appIsStable()).toBe(false)

      resolve('v1')

      expect(appIsStable()).toBe(true)
      expect(results.map((result) => result.data())).toEqual(['v1', 'v1', 'v1'])
    }))

    it('keeps the app busy until a request its component left lands', fakeAsync(() => {
      const { queryFn, requests: sent } = promiseRequests<string>()
      const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

      // A promise can't be stopped: the request runs on, and its response
      // goes into the cache.
      fixture.destroy()

      expect(appIsStable()).toBe(false)

      sent[0].resolve('v1')

      expect(appIsStable()).toBe(true)
      expect(client.getQueryData(['todos'])).toBe('v1')
    }))

    it('keeps the app busy with zone.js too, while the response comes from outside the Angular zone', fakeAsync(() => {
      reprovide(provideQueryClient())

      const { queryFn, resolve } = requests<string>()

      mount(() => ({ queryKey: ['todos'], queryFn }))

      // zone.js waits only for what runs in the Angular zone. A response
      // that comes from outside it, from a socket opened outside the zone or
      // from a test that answers the request itself, leaves the zone nothing
      // to wait for.
      expect(appIsStable()).toBe(false)

      resolve('v1')

      expect(appIsStable()).toBe(true)
    }))

    it('keeps a server render waiting until the data is in', fakeAsync(() => {
      reprovide(provideZonelessChangeDetection(), provideQueryClient(), {
        provide: PLATFORM_ID,
        useValue: 'server',
      })

      const { queryFn, resolve } = requests<string>()
      const { result } = mount(() => ({ queryKey: ['todos'], queryFn }))

      expect(appIsStable()).toBe(false)

      resolve('v1')

      expect(appIsStable()).toBe(true)
      expect(result.data()).toBe('v1')
    }))

    // zone.js counts the app as busy while a timer set in the Angular zone is
    // pending, and a component's effects run there. A query's own timers
    // mustn't hold the app up: while it's busy, whenStable() waits, and
    // Angular's HTTP transfer cache answers the app's requests with the
    // server's responses.
    describe('with zone.js', () => {
      beforeEach(() => reprovide(provideQueryClient()))

      it('lets the app settle between polls, and still shows the data of each', fakeAsync(() => {
        let price = 0

        @Component({
          template: `
            {{ prices.data() }}
          `,
        })
        class Prices {
          readonly prices = injectQuery(() => ({
            queryKey: ['prices'],
            queryFn: () => of(++price),
            refetchInterval: 1000,
          }))
        }

        const fixture = TestBed.createComponent(Prices)

        fixture.autoDetectChanges()

        expect(appIsStable()).toBe(true)
        expect(fixture.nativeElement.textContent.trim()).toBe('1')

        tick(1000)

        expect(appIsStable()).toBe(true)
        expect(fixture.nativeElement.textContent.trim()).toBe('2')

        fixture.destroy()
      }))

      it('lets the app settle once the last component showing the query is gone, and still removes the query gcTime later', fakeAsync(() => {
        const { fixture } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => of('v1'),
        }))

        // As a route change or an @if does it: in the Angular zone.
        TestBed.inject(NgZone).run(() => fixture.destroy())

        expect(appIsStable()).toBe(true)

        tick(5 * 60_000)

        expect(client.getQueryData(['todos'])).toBeUndefined()
      }))

      // A request can leave a timer of its own running after the response, as
      // Node's fetch() does.
      it('lets the app settle once the data is in, though the request leaves a timer running', fakeAsync(() => {
        const { result } = mount(() => ({
          queryKey: ['todos'],
          queryFn: () => {
            setTimeout(() => undefined, 10_000)

            return of('v1')
          },
        }))

        expect(result.data()).toBe('v1')
        expect(appIsStable()).toBe(true)
      }))

      // Angular ticks from outside the zone when a test calls TestBed.tick(),
      // or an app calls ApplicationRef.tick() there. Entering the zone for an
      // answer that comes at once would make Angular start another tick in
      // the middle of that one (NG0101).
      it('lets Angular tick from outside the zone while a query answers at once', () => {
        const handleError = spyOn(TestBed.inject(ErrorHandler), 'handleError')
        const result = injectQuery(
          () => ({ queryKey: ['todos'], queryFn: () => of('v1') }),
          { injector: TestBed.inject(Injector) },
        )

        TestBed.tick()

        expect(result.data()).toBe('v1')
        expect(handleError).not.toHaveBeenCalled()
      })

      // The same for a request asked for from inside the zone, answered in
      // the middle of such a tick, as a test double answering in a lifecycle
      // hook does. A failure with a retry to come leaves nothing else in the
      // zone to wait for.
      it('lets Angular tick from outside the zone while a failure comes in, a retry to follow', () => {
        const handleError = spyOn(TestBed.inject(ErrorHandler), 'handleError')
        const response = new Subject<string>()
        let answer: (() => void) | undefined

        @Component({
          template: `
            {{ todos.failureCount() }}
          `,
        })
        class TodoList implements DoCheck {
          readonly todos = injectQuery(() => ({
            queryKey: ['todos'],
            queryFn: () => response,
            retry: 1,
            retryDelay: 10,
          }))

          ngDoCheck(): void {
            answer?.()
            answer = undefined
          }
        }

        const fixture = TestBed.createComponent(TodoList)

        // Change detection runs in the zone here, and asks for the query.
        fixture.detectChanges()
        answer = () => response.error(new Error('down'))
        TestBed.tick()

        expect(fixture.componentInstance.todos.failureCount()).toBe(1)
        expect(handleError).not.toHaveBeenCalled()
      })
    })
  })

  // What a query does when it sets none of these options. The Important
  // Defaults docs page states each of them, so a change here goes there too.
  describe('built-in defaults', () => {
    it('removes a query 5 minutes after the last component showing it is gone', fakeAsync(() => {
      const { fixture } = mount(() => ({
        queryKey: ['todos'],
        queryFn: () => of('v1'),
      }))

      fixture.destroy()

      tick(5 * 60_000 - 1)
      expect(client.getQueryData(['todos'])).toBe('v1')

      tick(1)
      expect(client.getQueryData(['todos'])).toBeUndefined()
    }))

    it('retries a failing query 3 times, 1 s, 2 s and 4 s apart, and shows the error after the last', fakeAsync(() => {
      const start = Date.now()
      const sent: number[] = []
      const { result } = mount<string>(() => ({
        queryKey: ['todos'],
        queryFn: () => {
          sent.push(Date.now() - start)

          return throwError(() => new Error('down'))
        },
      }))

      tick(6_999)
      expect(result.isError()).toBe(false)
      expect(result.failureCount()).toBe(3)

      tick(1)
      expect(result.isError()).toBe(true)
      expect(result.failureCount()).toBe(4)

      tick(60_000)
      expect(sent).toEqual([0, 1_000, 3_000, 7_000])
    }))

    it('refetches cached data in the background when another component shows the key', () => {
      const { queryFn, resolve } = requests<string>()
      const first = mount(() => ({ queryKey: ['todos'], queryFn }))

      resolve('v1')
      first.fixture.detectChanges()

      const second = mount(() => ({ queryKey: ['todos'], queryFn }))

      expect(queryFn).toHaveBeenCalledTimes(2)
      // The cached data shows while the refetch runs.
      expect(second.result.data()).toBe('v1')
      expect(second.result.isFetching()).toBe(true)
    })

    it('refetches cached data in the background when the key switches back to it', () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result, value } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn }),
        1,
      )

      resolve('todo 1')
      fixture.detectChanges()
      value.set(2)
      fixture.detectChanges()
      resolve('todo 2')
      fixture.detectChanges()
      value.set(1)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(result.data()).toBe('todo 1')
      expect(result.isFetching()).toBe(true)
    })

    it("doesn't refetch fresh data when the key switches back to it", () => {
      const { queryFn, resolve } = requests<string>()
      const { fixture, result, value } = mount(
        (id) => ({ queryKey: ['todo', id()], queryFn, staleTime: 60_000 }),
        1,
      )

      resolve('todo 1')
      fixture.detectChanges()
      value.set(2)
      fixture.detectChanges()
      resolve('todo 2')
      fixture.detectChanges()
      value.set(1)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(result.data()).toBe('todo 1')
      expect(result.isFetching()).toBe(false)
    })

    it('refetches cached data in the background when enabled turns true', () => {
      const { queryFn } = requests<string>()

      client.setQueryData(['todos'], 'cached')

      const { fixture, result, value } = mount<string, Error, boolean>(
        (enabled) => ({ queryKey: ['todos'], queryFn, enabled: enabled() }),
        false,
      )

      expect(queryFn).not.toHaveBeenCalled()

      value.set(true)
      fixture.detectChanges()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.data()).toBe('cached')
      expect(result.isFetching()).toBe(true)
    })

    it("doesn't refetch the data on screen as time passes", fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of('v1'))
      const { fixture } = mount(() => ({ queryKey: ['todos'], queryFn }))

      for (let minute = 1; minute <= 10; minute++) {
        tick(60_000)
        fixture.detectChanges()
      }

      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    // A render waits for no retry: the page shows the error, and the browser
    // tries again once it takes over. A retry the query or the app asks for
    // still applies.
    describe('on the server', () => {
      beforeEach(() =>
        reprovide(provideQueryClient(), {
          provide: PLATFORM_ID,
          useValue: 'server',
        }),
      )

      it("doesn't retry a failing query, so the page shows the error at once", () => {
        const error = new Error('down')
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() => throwError(() => error))
        const { fixture, result } = mount<string>(() => ({
          queryKey: ['todos'],
          queryFn,
        }))

        expect(result.isError()).toBe(true)
        expect(result.error()).toBe(error)
        expect(queryFn).toHaveBeenCalledTimes(1)
        // With zone.js, a server render writes out the page only once no
        // timer is pending.
        expect(TestBed.inject(NgZone).hasPendingMacrotasks).toBe(false)

        fixture.destroy()
      })

      it('retries a failing query as the query asks', fakeAsync(() => {
        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() => throwError(() => new Error('down')))
        const { result } = mount<string>(() => ({
          queryKey: ['todos'],
          queryFn,
          retry: 1,
        }))

        tick(999)
        expect(result.isError()).toBe(false)

        tick(1)
        expect(result.isError()).toBe(true)
        expect(queryFn).toHaveBeenCalledTimes(2)
      }))

      it('retries a failing query as the app asks', fakeAsync(() => {
        reprovide(
          provideQueryClient(withDefaultOptions({ queries: { retry: 1 } })),
          { provide: PLATFORM_ID, useValue: 'server' },
        )

        const queryFn = jasmine
          .createSpy('queryFn')
          .and.callFake(() => throwError(() => new Error('down')))
        const { result } = mount<string>(() => ({
          queryKey: ['todos'],
          queryFn,
        }))

        tick(999)
        expect(result.isError()).toBe(false)

        tick(1)
        expect(result.isError()).toBe(true)
        expect(queryFn).toHaveBeenCalledTimes(2)
      }))
    })
  })

  describe('injection context', () => {
    it('throws when called outside an injection context', () => {
      expect(() =>
        injectQuery(() => ({ queryKey: ['x'], queryFn: () => of(1) })),
      ).toThrowError(/NG0203|injection context/)
    })

    it('works outside an injection context when given an injector', () => {
      const injector = TestBed.inject(Injector)
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(7))

      const result = injectQuery(
        () => ({ queryKey: ['inj'], queryFn, staleTime: Infinity }),
        { injector },
      )

      // Effects are tied to the environment injector; flush them explicitly.
      TestBed.tick()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(result.isSuccess()).toBe(true)
      expect(result.data()).toBe(7)
    })
  })
})
