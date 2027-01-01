import { fakeAsync, flushMicrotasks, tick } from '@angular/core/testing'
import {
  type Observable,
  concatMap,
  filter,
  map,
  of,
  Subject,
  throwError,
} from 'rxjs'

import { settled } from '../../spec-helpers/promises'
import { createQuery } from '../../spec-helpers/query'
import { CancelledError } from './cancelled-error'
import {
  type FetchBehavior,
  type QuerySubscriber,
  applyInitialData,
} from './query'
import { deferred } from './utils'

// An observer that never wants the query fetched, for specs that only count
// observers.
function stubObserver(): QuerySubscriber<number> {
  return {
    fetchOptions: () => null,
    refetchOptions: () => null,
    asksFor: () => true,
    fetches: () => true,
    structuralSharing: () => true,
    onReset: () => undefined,
  }
}

// How an observer that wants the query fetched would fetch it.
type ObserverOptions = NonNullable<
  ReturnType<QuerySubscriber<number>['fetchOptions']>
>

// An observer that wants the query fetched with `queryFn`, and refetched on
// window focus and reconnect while its data is stale, unless `options` say
// otherwise.
function activeObserver(
  queryFn: () => Observable<number>,
  options: Partial<ObserverOptions> = {},
): QuerySubscriber<number> {
  const fetchOptions = (): ObserverOptions => ({
    queryFn,
    retry: 0,
    retryDelay: 0,
    structuralSharing: true,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    ...options,
  })

  return {
    fetchOptions,
    refetchOptions: fetchOptions,
    asksFor: () => true,
    fetches: () => true,
    structuralSharing: () => true,
    onReset: () => undefined,
  }
}

describe('Query', () => {
  it('starts in a pending state with no data', () => {
    const { query } = createQuery<number>()
    const state = query.state()

    expect(state.status).toBe('pending')
    expect(state.data).toBeUndefined()
    expect(state.fetchStatus).toBe('idle')
  })

  it('resolves an Observable queryFn to success', () => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => of(42) })

    const state = query.state()

    expect(state.status).toBe('success')
    expect(state.data).toBe(42)
    expect(state.fetchStatus).toBe('idle')
  })

  it('allows a new fetch once the previous one has completed', () => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => of(1) })
    query.fetch({ queryFn: () => of(2) })

    expect(query.state().data).toBe(2)
  })

  it('cancel() aborts an in-flight fetch without resolving it', fakeAsync(() => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => Promise.resolve(1) })
    query.cancel()
    tick()

    expect(query.state().status).toBe('pending')
    expect(query.state().data).toBeUndefined()
    // fetchStatus mustn't stay 'fetching' after cancel.
    expect(query.state().fetchStatus).toBe('idle')
  }))

  it('resolves a Promise queryFn to success', fakeAsync(() => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => Promise.resolve(7) })
    tick()

    expect(query.state().status).toBe('success')
    expect(query.state().data).toBe(7)
  }))

  it("sets fetchStatus to 'fetching' while a Promise is in flight", fakeAsync(() => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => Promise.resolve(1) })
    expect(query.state().fetchStatus).toBe('fetching')

    tick()
    expect(query.state().fetchStatus).toBe('idle')
  }))

  it('ignores a concurrent fetch while one is in flight', fakeAsync(() => {
    const { query } = createQuery<number>()
    const first = jasmine.createSpy('first').and.returnValue(Promise.resolve(1))
    const second = jasmine.createSpy('second')

    query.fetch({ queryFn: first })
    query.fetch({ queryFn: second })
    tick()

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  }))

  it('transitions to error when the queryFn fails', () => {
    const { query } = createQuery<number>()
    const err = new Error('boom')

    query.fetch({ queryFn: () => throwError(() => err) })

    const state = query.state()

    expect(state.status).toBe('error')
    expect(state.error).toBe(err)
    expect(state.fetchStatus).toBe('idle')
  })

  it('errors when the queryFn completes without emitting', () => {
    const { query } = createQuery<number>()

    query.fetch({ queryFn: () => of<number>() })

    expect(query.state().status).toBe('error')
    expect(query.state().error?.message).toBe(
      'Query function for ["key"] completed without emitting a value',
    )
  })

  // undefined is what a query holds while it has no data, so a queryFn that
  // produces it fails the fetch, as one that produces nothing does. null is
  // data.
  describe('a queryFn that produces undefined', () => {
    const message =
      'Query function for ["key"] produced undefined; return null for no data'

    it('fails the fetch when its Observable emits undefined', () => {
      const { query } = createQuery<number | undefined>()

      query.fetch({ queryFn: () => of(undefined) })

      const state = query.state()

      expect(state.status).toBe('error')
      expect(state.error?.message).toBe(message)
      expect(state.data).toBeUndefined()
      expect(state.dataUpdatedAt).toBe(0)
    })

    it('fails the fetch when its Promise resolves undefined', fakeAsync(() => {
      const { query } = createQuery<number | undefined>()

      query.fetch({ queryFn: () => Promise.resolve(undefined) })
      flushMicrotasks()

      expect(query.state().status).toBe('error')
      expect(query.state().error?.message).toBe(message)
    }))

    // As with one that produces nothing: the request went through, and
    // another one would bring the same.
    it('does not retry it', fakeAsync(() => {
      const { query } = createQuery<number | undefined>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(of(undefined))

      query.fetch({ queryFn, retry: 3, retryDelay: 10 })
      tick(100)

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(query.state().status).toBe('error')
    }))

    // Nor is retry asked about it: the failure is the query's own finding,
    // not the server's, which a retry function reading a status expects.
    it("doesn't ask retry about it", fakeAsync(() => {
      const { query } = createQuery<number | undefined>()
      const retry = jasmine.createSpy('retry').and.returnValue(true)

      query.fetch({ queryFn: () => of(undefined), retry, retryDelay: 10 })
      tick(100)

      expect(retry).not.toHaveBeenCalled()
      expect(query.state().status).toBe('error')
    }))

    it('keeps the data the query holds', () => {
      const { query } = createQuery<number | undefined>()

      query.fetch({ queryFn: () => of(5) })
      query.fetch({ queryFn: () => of(undefined) })

      const state = query.state()

      expect(state.status).toBe('error')
      expect(state.error?.message).toBe(message)
      expect(state.data).toBe(5)
    })

    it('fails before a structuralSharing function gets undefined', () => {
      const { query } = createQuery<number[] | undefined>()
      // Like most merges, it expects new data, and throws on undefined.
      const structuralSharing = jasmine
        .createSpy('structuralSharing')
        .and.callFake((_oldData: unknown, newData: number[]) => newData.slice())

      query.fetch({ queryFn: () => of(undefined), structuralSharing })

      expect(structuralSharing).not.toHaveBeenCalled()
      expect(query.state().error?.message).toBe(message)
    })

    it('keeps null as data', () => {
      const { query } = createQuery<number | null>()

      query.fetch({ queryFn: () => of(null) })

      expect(query.state().status).toBe('success')
      expect(query.state().data).toBeNull()
    })
  })

  it('retries the configured number of times then succeeds', fakeAsync(() => {
    const { query } = createQuery<number>()
    let attempts = 0
    const queryFn = () => {
      attempts++

      return attempts < 3 ? throwError(() => new Error('fail')) : of(99)
    }

    query.fetch({ queryFn, retry: 3, retryDelay: () => 10 })
    tick(100)

    expect(attempts).toBe(3)
    expect(query.state().status).toBe('success')
    expect(query.state().data).toBe(99)
  }))

  it('tracks fetchFailureCount and fetchFailureReason across retries', fakeAsync(() => {
    const { query } = createQuery<number>()
    const err = new Error('nope')

    // retry: 2 -> 3 attempts total before giving up.
    query.fetch({
      queryFn: () => throwError(() => err),
      retry: 2,
      retryDelay: () => 10,
    })
    tick(100)

    const state = query.state()

    expect(state.status).toBe('error')
    expect(state.error).toBe(err)
    expect(state.fetchFailureCount).toBe(3)
    expect(state.fetchFailureReason).toBe(err)
  }))

  // A retry asks for a queryFn again rather than running the first one once
  // more: one that reads its key's value when it runs may belong to a
  // component that has moved on to another key by then.
  describe('the queryFn a retry runs', () => {
    // A queryFn whose request fails.
    function failing(): jasmine.Spy<() => Observable<number>> {
      return jasmine
        .createSpy('failing')
        .and.returnValue(throwError(() => new Error('down')))
    }

    it("leaves the first attempt to the caller's queryFn", () => {
      const { query } = createQuery<number>()
      const caller = jasmine.createSpy('caller').and.returnValue(of(1))
      const observed = jasmine.createSpy('observed').and.returnValue(of(2))

      query.addObserver(activeObserver(observed))
      query.fetch({ queryFn: caller })

      expect(caller).toHaveBeenCalledTimes(1)
      expect(observed).not.toHaveBeenCalled()
    })

    it('is that of the first observer that wants the query fetched', fakeAsync(() => {
      const { query } = createQuery<number>()
      const started = failing()
      const first = jasmine.createSpy('first').and.returnValue(of(2))
      const second = jasmine.createSpy('second').and.returnValue(of(3))

      query.addObserver(stubObserver())
      query.addObserver(activeObserver(first))
      query.addObserver(activeObserver(second))
      query.fetch({ queryFn: started, retry: 1, retryDelay: 10 })
      tick(10)

      expect(started).toHaveBeenCalledTimes(1)
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).not.toHaveBeenCalled()
      expect(query.state().data).toBe(2)
    }))

    it('counts a queryFn that throws rather than returning as the first attempt', fakeAsync(() => {
      const { query } = createQuery<number>()
      const started = jasmine.createSpy('started').and.throwError('down')
      const observed = jasmine.createSpy('observed').and.returnValue(of(2))

      query.addObserver(activeObserver(observed))
      query.fetch({ queryFn: started, retry: 1, retryDelay: 10 })
      tick(10)

      expect(started).toHaveBeenCalledTimes(1)
      expect(observed).toHaveBeenCalledTimes(1)
    }))

    it('is that of whoever joined the fetch last while no observer wants it fetched', fakeAsync(() => {
      const { query } = createQuery<number>()
      const started = failing()
      const joined = jasmine.createSpy('joined').and.returnValue(of(2))

      query.addObserver(stubObserver())
      query.fetch({ queryFn: started, retry: 1, retryDelay: 10 })
      query.fetch({ queryFn: joined })
      tick(10)

      expect(started).toHaveBeenCalledTimes(1)
      expect(joined).toHaveBeenCalledTimes(1)
      expect(query.state().data).toBe(2)
    }))

    it("is the fetch's own once it replaced another that someone joined", fakeAsync(() => {
      const { query } = createQuery<number>()
      const replacing = jasmine.createSpy('replacing').and.returnValues(
        throwError(() => new Error('down')),
        of(2),
      )
      const joined = jasmine.createSpy('joined')

      query.fetch({ queryFn: () => new Subject<number>() })
      query.fetch({ queryFn: joined })
      query.fetch(
        { queryFn: replacing, retry: 1, retryDelay: 10 },
        { cancelRefetch: true },
      )
      tick(10)

      expect(joined).not.toHaveBeenCalled()
      expect(replacing).toHaveBeenCalledTimes(2)
      expect(query.state().data).toBe(2)
    }))
  })

  // A caller may say how a fetch gets its data from its requests, as the
  // pages of a list are fetched one request each.
  describe('a fetch with a behavior', () => {
    it('starts the behavior once, with the data the query holds as the fetch starts, and makes its attempt again for each retry', fakeAsync(() => {
      const { query } = createQuery<number>()
      const starts: Array<number | undefined> = []
      // What an attempt gives says how many attempts it has seen: they count
      // in the behavior, as one that fetches pages keeps those it has.
      const behavior: FetchBehavior<number, number> = ({ data }) => {
        let attempts = 0

        starts.push(data)

        return ({ request }) => {
          attempts++

          return request()!.pipe(map((value) => value * 10 + attempts))
        }
      }
      let requests = 0

      query.setData(1)
      query.fetch({
        queryFn: () =>
          ++requests === 1 ? throwError(() => new Error('blip')) : of(2),
        retry: 1,
        retryDelay: 10,
        behavior,
      })
      // A write during the fetch starts nothing.
      query.setData(5)
      tick(10)

      expect(starts).toEqual([1])
      expect(query.state().data).toBe(22)
    }))

    it("hands the query function what the behavior adds for a request, on top of the key and the signal, which it can't replace", () => {
      const { query } = createQuery<number>()
      const contexts: Array<Record<string, unknown>> = []
      const behavior: FetchBehavior<number, number> =
        () =>
        ({ request }) =>
          request({
            pageParam: 2,
            queryKey: ['other'],
            signal: 'not a signal',
          })!

      query.fetch({
        queryFn: (context) => {
          contexts.push({ ...context })

          return of(1)
        },
        behavior,
      })

      expect(contexts.length).toBe(1)
      expect(contexts[0]['pageParam']).toBe(2)
      expect(contexts[0]['queryKey']).toEqual(['key'])
      expect(contexts[0]['signal']).toBeInstanceOf(AbortSignal)
    })

    it('checks each request it makes: one that gives undefined fails the fetch, with no retry', fakeAsync(() => {
      const { query } = createQuery<
        Array<number | undefined>,
        Error,
        number | undefined
      >()
      // Two requests an attempt, as two pages, combined into what the query
      // stores.
      const behavior: FetchBehavior<
        number | undefined,
        Array<number | undefined>
      > =
        () =>
        ({ request }) =>
          request()!.pipe(
            concatMap((first) =>
              request()!.pipe(map((second) => [first, second])),
            ),
          )
      let requests = 0

      query.fetch({
        queryFn: () => of(++requests === 2 ? undefined : requests),
        retry: 3,
        retryDelay: 10,
        behavior,
      })
      tick(100)

      expect(requests).toBe(2)
      expect(query.state().status).toBe('error')
      expect(query.state().error?.message).toBe(
        'Query function for ["key"] produced undefined; return null for no data',
      )
      expect(query.state().fetchFailureCount).toBe(1)
    }))

    // Whatever the behavior makes of its requests, a fetch lands data or
    // fails: it never waits on an attempt that ended with nothing.
    it('fails the fetch when an attempt gives no data, with no retry', fakeAsync(() => {
      const { query, tasks } = createQuery<number>()
      const behavior: FetchBehavior<number, number> =
        () =>
        ({ request }) =>
          request()!.pipe(filter(() => false))
      let requests = 0
      const fetched = settled(
        query.fetch({
          queryFn: () => of(++requests),
          retry: 3,
          retryDelay: 10,
          behavior,
        }),
      )

      tick(100)

      expect(requests).toBe(1)
      expect(query.state().status).toBe('error')
      expect(query.state().error?.message).toBe(
        'Query function for ["key"] completed without emitting a value',
      )
      expect(query.state().fetchStatus).toBe('idle')
      expect(fetched.error).toBe(query.state().error)
      expect(tasks.held).toBe(0)
    }))

    it('fails the fetch when an attempt gives undefined, with no retry, and keeps the data', fakeAsync(() => {
      const { query } = createQuery<number | undefined, Error, number>()
      const behavior: FetchBehavior<number, number | undefined> =
        () =>
        ({ request }) =>
          request()!.pipe(map(() => undefined))
      const structuralSharing = jasmine
        .createSpy('structuralSharing')
        .and.callFake((_oldData: unknown, newData: number) => newData)
      let requests = 0

      query.setData(5)
      query.fetch({
        queryFn: () => of(++requests),
        retry: 3,
        retryDelay: 10,
        structuralSharing,
        behavior,
      })
      tick(100)

      expect(requests).toBe(1)
      expect(query.state().status).toBe('error')
      expect(query.state().error?.message).toBe(
        'Query function for ["key"] produced undefined; return null for no data',
      )
      expect(query.state().data).toBe(5)
      expect(structuralSharing).not.toHaveBeenCalled()
    }))

    // As a request that fails does: the call itself doesn't throw, so
    // whoever asks for the fetch along with others, as an invalidation
    // does, goes on to them.
    it('fails the fetch when the behavior throws as it starts', fakeAsync(() => {
      const { query, tasks } = createQuery<number>()
      const error = new Error('no next page')
      const behavior: FetchBehavior<number, number> = () => {
        throw error
      }
      let fetched: ReturnType<typeof settled> | undefined

      expect(() => {
        fetched = settled(query.fetch({ queryFn: () => of(1), behavior }))
      }).not.toThrow()
      flushMicrotasks()

      expect(query.state().status).toBe('error')
      expect(query.state().error).toBe(error)
      expect(query.state().fetchStatus).toBe('idle')
      expect(fetched?.error).toBe(error)
      expect(tasks.held).toBe(0)

      // Nothing is left in flight for the next fetch to join.
      query.fetch({ queryFn: () => of(2) })

      expect(query.state().data).toBe(2)
    }))

    describe('whose retry goes on from what an earlier attempt read', () => {
      // Two requests a fetch, the first kept once it's in: a retry after the
      // second one failed makes only that one again, as a list resumes at
      // the page that failed. Only an attempt that makes both starts over.
      const resuming: FetchBehavior<number, number[]> = () => {
        let kept: number | undefined

        return ({ request, startOver }) => {
          if (kept !== undefined) {
            const first = kept

            return request()!.pipe(map((second) => [first, second]))
          }

          startOver()

          return request()!.pipe(
            concatMap((first) => {
              kept = first

              return request()!.pipe(map((second) => [first, second]))
            }),
          )
        }
      }
      // The second request fails once.
      const flaky = (): { queryFn: () => Observable<number> } => {
        let requests = 0

        return {
          queryFn: () =>
            ++requests === 2
              ? throwError(() => new Error('down'))
              : of(requests),
        }
      }

      it('keeps the stale mark when the query is invalidated during the wait', fakeAsync(() => {
        const { query } = createQuery<number[], Error, number>()
        const { queryFn } = flaky()

        query.fetch({ queryFn, retry: 1, retryDelay: 10, behavior: resuming })
        // The first request's data predates this.
        query.invalidate()
        tick(10)

        expect(query.state().data).toEqual([1, 3])
        expect(query.state().isInvalidated).toBe(true)
      }))

      it('runs the refetch asked for during the wait once it lands', fakeAsync(() => {
        const { query } = createQuery<number[], Error, number>()
        const { queryFn } = flaky()

        query.fetch({ queryFn, retry: 1, retryDelay: 10, behavior: resuming })

        const refetched = settled(
          query.refetch({ queryFn, behavior: resuming }, { by: 'client' }),
        )

        tick(10)
        flushMicrotasks()

        // The refetch, made after the first load landed with [1, 3].
        expect(refetched.value).toEqual([4, 5])
      }))
    })

    // A fetch that adds to the data the query holds, as the next page of a
    // list does, makes none of it anew: the data's stale mark stays as it is.
    describe('that goes on from the data the query holds', () => {
      const appending: FetchBehavior<number, number[]> =
        ({ data }) =>
        ({ request }) =>
          request()!.pipe(map((value) => [...(data ?? []), value]))

      it('keeps the stale mark of that data', () => {
        const { query } = createQuery<number[], Error, number>()

        query.setData([1])
        query.invalidate()
        query.fetch({ queryFn: () => of(2), behavior: appending })

        expect(query.state().data).toEqual([1, 2])
        expect(query.state().isInvalidated).toBe(true)
      })

      it("leaves that data unmarked when it isn't marked", () => {
        const { query } = createQuery<number[], Error, number>()

        query.setData([1])
        query.fetch({ queryFn: () => of(2), behavior: appending })

        expect(query.state().data).toEqual([1, 2])
        expect(query.state().isInvalidated).toBe(false)
      })
    })

    // Each request after the first one of a fetch picks its query function
    // anew, as a retry does: a component may have moved on to another key
    // since the fetch started.
    describe('whose attempt makes more than one request', () => {
      // Two requests an attempt, as two pages of a list. When no query
      // function asks for the key by the second one, the attempt ends with
      // the first.
      const twoPages: FetchBehavior<string, string[]> =
        () =>
        ({ request, startOver }) => {
          startOver()

          return request()!.pipe(
            concatMap((first) => {
              const second = request()

              return second
                ? second.pipe(map((page) => [first, page]))
                : of([first])
            }),
          )
        }

      // A component showing the key ["key"] as id 'a', as its handle answers
      // the query. Its queryFn reads the id its options ask for when it's
      // called, as `() => api(this.id())` does. Its first request is answered
      // by hand, unless `answered` says otherwise; any other at once.
      function component(
        name: string,
        { enabled = true, answered = false } = {},
      ) {
        let id = 'a'
        let destroyed = false
        const calls: string[] = []
        const first = deferred<string>()
        const queryFn = (): Promise<string> => {
          calls.push(id)

          return calls.length === 1 && !answered
            ? first.promise
            : Promise.resolve(`${id} page ${calls.length} from ${name}`)
        }
        const handle: QuerySubscriber<string[], Error, string> = {
          fetchOptions: () =>
            enabled && !destroyed && id === 'a'
              ? {
                  queryFn,
                  retry: 0,
                  retryDelay: 0,
                  structuralSharing: false,
                  staleTime: 0,
                  refetchOnWindowFocus: false,
                  refetchOnReconnect: false,
                }
              : null,
          refetchOptions: () => null,
          asksFor: () => id === 'a',
          fetches: () => !destroyed && id === 'a',
          structuralSharing: () => false,
          onReset: () => undefined,
        }

        return {
          handle,
          queryFn,
          calls,
          first,
          moveTo: (next: string) => (id = next),
          goAway: () => (destroyed = true),
        }
      }

      it('ends the attempt with what it has once no query function asks for the key', fakeAsync(() => {
        const { query } = createQuery<string[], Error, string>()
        const shown = component('shown')
        const watching = component('watching', { enabled: false })

        query.addObserver(shown.handle)
        query.addObserver(watching.handle)

        const fetched = settled(
          query.fetch(
            { queryFn: shown.queryFn, behavior: twoPages },
            { by: shown.handle },
          ),
        )

        // The component moves on to id 'b' before the first page is in.
        shown.moveTo('b')
        shown.first.resolve('a page 1 from shown')
        flushMicrotasks()

        expect(shown.calls).toEqual(['a'])
        expect(query.state().data).toEqual(['a page 1 from shown'])
        expect(fetched.value).toEqual(['a page 1 from shown'])
      }))

      it('makes the next request with the queryFn of an enabled component that shows the key, once the one that asked moved on', fakeAsync(() => {
        const { query } = createQuery<string[], Error, string>()
        const moving = component('moving')
        const staying = component('staying', { answered: true })

        query.addObserver(moving.handle)
        query.addObserver(staying.handle)
        query.fetch(
          { queryFn: moving.queryFn, behavior: twoPages },
          { by: moving.handle },
        )
        moving.moveTo('b')
        moving.first.resolve('a page 1 from moving')
        flushMicrotasks()

        expect(moving.calls).toEqual(['a'])
        expect(staying.calls).toEqual(['a'])
        expect(query.state().data).toEqual([
          'a page 1 from moving',
          'a page 1 from staying',
        ])
      }))

      // Once nothing shows the query, a fetch that leaving can't stop runs on
      // to its end, every request of it: its response is kept for whoever
      // comes back.
      it('goes on with the queryFn of a component that went away, which still asks for the key', fakeAsync(() => {
        const { query } = createQuery<string[], Error, string>()
        const leaving = component('leaving')

        query.addObserver(leaving.handle)
        query.fetch(
          { queryFn: leaving.queryFn, behavior: twoPages },
          { by: leaving.handle },
        )
        leaving.goAway()
        query.removeObserver(leaving.handle)
        leaving.first.resolve('a page 1 from leaving')
        flushMicrotasks()

        expect(leaving.calls).toEqual(['a', 'a'])
        expect(query.state().data).toEqual([
          'a page 1 from leaving',
          'a page 2 from leaving',
        ])
      }))
    })
  })

  // A fetch that adds a page says which way, and the query keeps it, so every
  // component that shows the query can tell what the fetch in flight, or the
  // one that failed, was for.
  describe('the direction of a fetch', () => {
    it('is none for a new query', () => {
      const { query } = createQuery<number>()

      expect(query.state().fetchMeta).toBeNull()
    })

    it('is recorded as the fetch starts', () => {
      const { query } = createQuery<number>()

      query.fetch({
        queryFn: () => new Subject<number>(),
        direction: 'forward',
      })

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          fetchStatus: 'fetching',
          fetchMeta: { fetchMore: { direction: 'forward' } },
        }),
      )
    })

    it('is kept once the fetch fails', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      query.fetch({
        queryFn: () => throwError(() => new Error('down')),
        direction: 'backward',
      })

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          fetchStatus: 'idle',
          fetchMeta: { fetchMore: { direction: 'backward' } },
        }),
      )
    })

    it('is none for a fetch that adds no page', () => {
      const { query } = createQuery<number>()

      query.fetch({ queryFn: () => of(1), direction: 'forward' })
      query.fetch({ queryFn: () => new Subject<number>() })

      expect(query.state().fetchMeta).toBeNull()
    })

    it('goes back to that of the fetch that failed when the next one is stopped with nothing in its place', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      query.fetch({
        queryFn: () => throwError(() => new Error('down')),
        direction: 'forward',
      })
      query.fetch({ queryFn: () => new Subject<number>() })
      query.cancel()

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          fetchStatus: 'idle',
          fetchMeta: { fetchMore: { direction: 'forward' } },
        }),
      )
    })

    it('is that of the fetch that replaces the one in flight', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      query.fetch({
        queryFn: () => new Subject<number>(),
        direction: 'forward',
      })
      query.fetch(
        { queryFn: () => new Subject<number>() },
        { cancelRefetch: true },
      )

      expect(query.state().fetchMeta).toBeNull()
    })

    it("isn't changed by a fetch that joins the one in flight", () => {
      const { query } = createQuery<number>()

      query.fetch({
        queryFn: () => new Subject<number>(),
        direction: 'forward',
      })
      query.fetch({
        queryFn: () => new Subject<number>(),
        direction: 'backward',
      })

      expect(query.state().fetchMeta).toEqual({
        fetchMore: { direction: 'forward' },
      })
    })

    it('is handed to the behavior, along with the data the query holds', () => {
      const { query } = createQuery<number>()
      const starts: Array<Parameters<FetchBehavior<number, number>>[0]> = []
      const behavior: FetchBehavior<number, number> = (start) => {
        starts.push(start)

        return ({ request }) => request()!
      }

      query.setData(1)
      query.fetch({ queryFn: () => of(2), behavior, direction: 'backward' })
      query.fetch({ queryFn: () => of(3), behavior })

      expect(starts).toEqual([
        { data: 1, direction: 'backward' },
        { data: 2, direction: undefined },
      ])
    })
  })

  describe('fetching after a failure', () => {
    it("goes back to 'pending' with no error while it has no data", () => {
      const { query } = createQuery<number>()

      query.fetch({ queryFn: () => throwError(() => new Error('down')) })
      query.fetch({ queryFn: () => new Subject<number>() })

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'pending',
          error: null,
          fetchStatus: 'fetching',
          fetchFailureCount: 0,
          fetchFailureReason: null,
        }),
      )
    })

    it("keeps 'error' and the error while it has data", () => {
      const { query } = createQuery<number>()
      const error = new Error('down')

      query.fetch({ queryFn: () => of(1) })
      query.fetch({ queryFn: () => throwError(() => error) })
      query.fetch({ queryFn: () => new Subject<number>() })

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          data: 1,
          status: 'error',
          error,
          fetchStatus: 'fetching',
        }),
      )
    })
  })

  // A fetch stopped with nothing in its place leaves the query as it was
  // before the fetch, apart from what was written into it meanwhile.
  describe('stopping a fetch', () => {
    // The query failed with `error`, and a fetch tries it again.
    function failedAndTriedAgain(error: Error) {
      const { query } = createQuery<number>()

      query.fetch({ queryFn: () => throwError(() => error) })
      query.fetch({ queryFn: () => new Subject<number>() })

      return query
    }

    it('puts back the status, error and failure fields the fetch started from', () => {
      const error = new Error('down')
      const query = failedAndTriedAgain(error)

      query.cancel()

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          error,
          fetchFailureCount: 1,
          fetchFailureReason: error,
          fetchStatus: 'idle',
        }),
      )
    })

    it('puts back failure fields that changed while the fetch retried', fakeAsync(() => {
      const { query } = createQuery<number>()
      const first = new Error('first')

      // Two attempts, both failed.
      query.fetch({
        queryFn: () => throwError(() => first),
        retry: 1,
        retryDelay: 10,
      })
      tick(10)
      query.fetch({
        queryFn: () => throwError(() => new Error('second')),
        retry: 1,
        retryDelay: 100,
      })

      // Its first attempt failed, and the retry is waiting.
      expect(query.state().fetchFailureCount).toBe(1)

      query.cancel()

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          error: first,
          fetchFailureCount: 2,
          fetchFailureReason: first,
        }),
      )
    }))

    it('goes back to where the first fetch started when another replaced it', () => {
      const error = new Error('down')
      const query = failedAndTriedAgain(error)

      query.fetch(
        { queryFn: () => new Subject<number>() },
        { cancelRefetch: true },
      )
      query.cancel()

      expect(query.state().status).toBe('error')
      expect(query.state().error).toBe(error)
    })

    it('goes back to what was written during the fetch', () => {
      const query = failedAndTriedAgain(new Error('down'))

      query.setData(5)
      query.cancel()

      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'success',
          data: 5,
          error: null,
          fetchStatus: 'idle',
        }),
      )
    })

    it('keeps a stale mark set during the fetch', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      query.fetch({ queryFn: () => new Subject<number>() })
      query.invalidate()
      query.cancel()

      expect(query.state().isInvalidated).toBe(true)
    })

    it('puts nothing back once the fetch has landed, either way', () => {
      const { query } = createQuery<number>()
      const later = new Error('later')

      query.fetch({ queryFn: () => throwError(() => new Error('down')) })
      query.fetch({ queryFn: () => of(2) })
      query.cancel()

      expect(query.state().status).toBe('success')

      query.fetch({ queryFn: () => throwError(() => later) })
      query.cancel()

      expect(query.state().status).toBe('error')
      expect(query.state().error).toBe(later)
    })

    it('puts nothing back once it has been stopped', () => {
      const query = failedAndTriedAgain(new Error('down'))

      query.cancel()
      query.setData(5)
      query.cancel()

      expect(query.state().status).toBe('success')
      expect(query.state().data).toBe(5)
    })

    it('goes back when the last observer leaves', fakeAsync(() => {
      const error = new Error('down')
      const query = failedAndTriedAgain(error)
      const observer = stubObserver()

      query.addObserver(observer)
      query.removeObserver(observer)

      expect(query.state().status).toBe('error')
      expect(query.state().error).toBe(error)
      expect(query.state().fetchStatus).toBe('idle')
    }))

    it('stops a fetch that its own queryFn cancels while it runs', () => {
      const { query } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({
        queryFn: () => {
          query.cancel()

          return response
        },
      })

      expect(response.observed).toBe(false)

      response.next(1)

      expect(query.state().status).toBe('pending')
      expect(query.state().data).toBeUndefined()
    })

    it('goes back when the query is destroyed', () => {
      const error = new Error('down')
      const query = failedAndTriedAgain(error)

      query.destroy()

      expect(query.state().status).toBe('error')
      expect(query.state().error).toBe(error)
      expect(query.state().fetchStatus).toBe('idle')
    })
  })

  describe('cancelRefetch', () => {
    it('dedupes a concurrent fetch by default (cancelRefetch = false)', fakeAsync(() => {
      const { query } = createQuery<number>()
      const first = jasmine
        .createSpy('first')
        .and.returnValue(new Promise<number>(() => {})) // never resolves
      const second = jasmine.createSpy('second')

      query.fetch({ queryFn: first })
      query.fetch({ queryFn: second }) // no cancelRefetch → ignored

      expect(first).toHaveBeenCalledTimes(1)
      expect(second).not.toHaveBeenCalled()
    }))

    it('cancels the in-flight fetch and starts a fresh one when cancelRefetch = true', fakeAsync(() => {
      const { query } = createQuery<number>()
      const first = jasmine
        .createSpy('first')
        .and.returnValue(new Promise<number>(() => {})) // never resolves
      const second = jasmine
        .createSpy('second')
        .and.returnValue(Promise.resolve(2))

      query.fetch({ queryFn: first })
      query.fetch({ queryFn: second }, { cancelRefetch: true }) // force: cancel first, run second
      tick()

      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
      expect(query.state().data).toBe(2)
    }))

    it('a late result from a cancelled fetch does not overwrite the new one', fakeAsync(() => {
      const { query } = createQuery<number>()
      let resolveFirst!: (value: number) => void
      const first = () =>
        new Promise<number>((resolve) => {
          resolveFirst = resolve
        })
      const second = () => Promise.resolve(2)

      query.fetch({ queryFn: first })
      query.fetch({ queryFn: second }, { cancelRefetch: true }) // cancel first, start second
      tick()
      expect(query.state().data).toBe(2)

      // The cancelled first fetch resolves late — it must not win.
      resolveFirst(1)
      tick()
      expect(query.state().data).toBe(2)
    }))
  })

  describe('dataUpdateCount, errorUpdateCount and errorUpdatedAt', () => {
    it('count each fetch that lands by its outcome, and keep the time of the last failure', fakeAsync(() => {
      const { query } = createQuery<number>()

      expect(query.state().dataUpdateCount).toBe(0)
      expect(query.state().errorUpdateCount).toBe(0)
      expect(query.state().errorUpdatedAt).toBe(0)

      query.fetch({ queryFn: () => of(1) })

      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(0)

      tick(100)

      const failedAt = Date.now()

      query.fetch({ queryFn: () => throwError(() => new Error('down')) })

      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(1)
      expect(query.state().errorUpdatedAt).toBe(failedAt)

      tick(100)
      query.fetch({ queryFn: () => of(2) })

      expect(query.state().dataUpdateCount).toBe(2)
      expect(query.state().errorUpdateCount).toBe(1)
      expect(query.state().errorUpdatedAt).toBe(failedAt)
    }))

    it('count a fetch once, with its outcome, however many attempts it takes', fakeAsync(() => {
      const { query } = createQuery<number>()
      let attempts = 0

      query.fetch({
        queryFn: () =>
          ++attempts < 3 ? throwError(() => new Error('down')) : of(attempts),
        retry: 2,
        retryDelay: 10,
      })
      tick(10)

      expect(query.state().fetchFailureCount).toBe(2)
      expect(query.state().dataUpdateCount).toBe(0)
      expect(query.state().errorUpdateCount).toBe(0)

      tick(10)

      expect(query.state().data).toBe(3)
      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(0)
    }))

    it('count a failed fetch once, at the time its last attempt fails', fakeAsync(() => {
      const { query } = createQuery<number>()

      query.fetch({
        queryFn: () => throwError(() => new Error('down')),
        retry: 2,
        retryDelay: 10,
      })
      tick(10)

      expect(query.state().fetchFailureCount).toBe(2)
      expect(query.state().errorUpdateCount).toBe(0)
      expect(query.state().errorUpdatedAt).toBe(0)

      tick(10)

      expect(query.state().status).toBe('error')
      expect(query.state().errorUpdateCount).toBe(1)
      expect(query.state().errorUpdatedAt).toBe(Date.now())
    }))

    it("don't count a fetch that is cancelled or replaced", () => {
      const { query } = createQuery<number>()
      const cancelled = new Subject<number>()
      const replaced = new Subject<number>()
      const replacing = new Subject<number>()

      query.fetch({ queryFn: () => of(1) })
      query.fetch({ queryFn: () => cancelled })
      query.cancel()

      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(0)

      query.fetch({ queryFn: () => replaced })
      query.fetch({ queryFn: () => replacing }, { cancelRefetch: true })

      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(0)

      replacing.next(2)

      expect(query.state().dataUpdateCount).toBe(2)
    })

    it('are in the change that restore() reports, along with the data it takes over', () => {
      const { query, cache } = createQuery<string[]>()

      query.restore(['a'], {
        dataUpdatedAt: 1,
        dataUpdateCount: 3,
        errorUpdateCount: 1,
        errorUpdatedAt: 2,
      })

      expect(cache.emit).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({
          type: 'updated',
          query: jasmine.objectContaining({
            state: jasmine.objectContaining({
              data: ['a'],
              dataUpdateCount: 3,
              errorUpdateCount: 1,
              errorUpdatedAt: 2,
            }),
          }),
        }),
      )
    })

    it('count a write by hand as data, but not a seed of initialData', () => {
      const { query } = createQuery<number>()

      applyInitialData(query, { initialData: 1 })

      expect(query.state().data).toBe(1)
      expect(query.state().dataUpdateCount).toBe(0)

      query.setData(2)

      expect(query.state().dataUpdateCount).toBe(1)
      expect(query.state().errorUpdateCount).toBe(0)
    })
  })

  // fetch() returns a promise of the data as the query stores it, shared by
  // every caller of one fetch.
  describe('fetch promise', () => {
    it('resolves with the data as the query stores it', fakeAsync(() => {
      const { query } = createQuery<{ id: number }>()

      query.setData({ id: 1 })

      const stored = query.state().data
      const result = settled(
        query.fetch({ queryFn: () => of({ id: 1 }), structuralSharing: true }),
      )

      flushMicrotasks()

      // Structural sharing kept the stored object, so that's what it resolves
      // with, not the equal one queryFn emitted.
      expect(result.value).toBe(stored)
    }))

    it('gives a caller that joins the fetch in flight the same promise', () => {
      const { query } = createQuery<number>()
      const first = query.fetch({ queryFn: () => new Subject<number>() })

      expect(query.fetch({ queryFn: () => of(2) })).toBe(first)
    })

    it('gives the next fetch a new promise once one has settled', () => {
      const { query } = createQuery<number>()
      const first = query.fetch({ queryFn: () => of(1) })

      expect(query.fetch({ queryFn: () => of(2) })).not.toBe(first)
    })

    it('rejects with the error once the retries are spent', fakeAsync(() => {
      const { query } = createQuery<number>()
      const error = new Error('down')
      const result = settled(
        query.fetch({
          queryFn: () => throwError(() => error),
          retry: 1,
          retryDelay: 10,
        }),
      )

      tick(9)
      expect(result).toEqual({})

      tick(1)
      expect(result.error).toBe(error)
    }))

    it('settles with the fetch that replaces it, however often it is replaced', fakeAsync(() => {
      const { query } = createQuery<number>()
      const responses = [0, 1, 2].map(() => new Subject<number>())
      let sent = 0
      const queryFn = () => responses[sent++]
      const first = settled(query.fetch({ queryFn }))
      const second = settled(query.fetch({ queryFn }, { cancelRefetch: true }))
      const third = settled(query.fetch({ queryFn }, { cancelRefetch: true }))

      // A replaced request that answers anyway changes nothing.
      responses[0].next(1)
      flushMicrotasks()
      expect(first).toEqual({})

      responses[2].next(3)
      flushMicrotasks()
      expect([first.value, second.value, third.value]).toEqual([3, 3, 3])
    }))

    it('rejects with the error of the fetch that replaces it', fakeAsync(() => {
      const { query } = createQuery<number>()
      const error = new Error('down')
      const replaced = settled(
        query.fetch({ queryFn: () => new Subject<number>() }),
      )

      query.fetch(
        { queryFn: () => throwError(() => error) },
        { cancelRefetch: true },
      )
      flushMicrotasks()

      expect(replaced.error).toBe(error)
    }))

    it('resolves with the data the query holds when the fetch is cancelled', fakeAsync(() => {
      const { query } = createQuery<number>()

      query.setData(1)

      const result = settled(
        query.fetch({ queryFn: () => new Subject<number>() }),
      )

      query.cancel()
      flushMicrotasks()

      expect(result.value).toBe(1)
    }))

    it('rejects with a CancelledError when the fetch is cancelled before there is data', fakeAsync(() => {
      const { query } = createQuery<number>()
      const result = settled(
        query.fetch({ queryFn: () => new Subject<number>() }),
      )

      query.cancel()
      flushMicrotasks()

      expect(result.error).toBeInstanceOf(CancelledError)
    }))

    it('rejects with a CancelledError when the query is destroyed, even with data', fakeAsync(() => {
      const { query } = createQuery<number>()

      query.setData(1)

      const result = settled(
        query.fetch({ queryFn: () => new Subject<number>() }),
      )

      query.destroy()
      flushMicrotasks()

      expect(result.error).toBeInstanceOf(CancelledError)
    }))

    it("doesn't surface a failure nobody waits for as an unhandled rejection", fakeAsync(() => {
      const { query } = createQuery<number>()

      query.fetch({ queryFn: () => throwError(() => new Error('down')) })
      query.fetch({ queryFn: () => new Subject<number>() })
      query.cancel()

      // fakeAsync rethrows an unhandled rejection when microtasks run.
      expect(() => flushMicrotasks()).not.toThrow()
      expect(query.state().status).toBe('error')
    }))
  })

  // A fetch in flight holds one of the app's pending tasks. Angular counts
  // the app as busy while any is held, so it's removed only once the state
  // shows how the fetch ended: whoever waits for the app to settle reads it.
  describe('pending task', () => {
    it('holds one while a fetch is in flight, and removes it once the data is in', () => {
      const { query, tasks } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({ queryFn: () => response })
      expect(tasks.held).toBe(1)

      response.next(1)
      response.complete()

      expect(tasks.removals).toEqual([
        {
          state: jasmine.objectContaining({
            status: 'success',
            data: 1,
            fetchStatus: 'idle',
          }),
          held: 0,
        },
      ])
    })

    it('removes it once the error is in', () => {
      const { query, tasks } = createQuery<number>()
      const error = new Error('down')

      query.fetch({ queryFn: () => throwError(() => error) })

      expect(tasks.removals).toEqual([
        {
          state: jasmine.objectContaining({
            status: 'error',
            error,
            fetchStatus: 'idle',
          }),
          held: 0,
        },
      ])
    })

    it('removes it once a cancelled fetch has put the state back', () => {
      const { query, tasks } = createQuery<number>()

      query.fetch({ queryFn: () => new Subject<number>() })
      query.cancel()

      expect(tasks.removals).toEqual([
        {
          state: jasmine.objectContaining({
            status: 'pending',
            fetchStatus: 'idle',
          }),
          held: 0,
        },
      ])
    })

    it('removes it when the query is destroyed', () => {
      const { query, tasks } = createQuery<number>()

      query.fetch({ queryFn: () => new Subject<number>() })
      query.destroy()

      expect(tasks.held).toBe(0)
      expect(tasks.removals.length).toBe(1)
    })

    it('takes none for a fetch that joins the one in flight', () => {
      const { query, tasks } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({ queryFn: () => response })
      query.fetch({ queryFn: () => new Subject<number>() })
      expect(tasks.held).toBe(1)

      response.next(1)
      response.complete()

      expect(tasks.held).toBe(0)
      expect(tasks.removals.length).toBe(1)
    })

    it('has a fetch that replaces the one in flight take its own before the old one lets go', () => {
      const { query, tasks } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({ queryFn: () => new Subject<number>() })
      query.fetch({ queryFn: () => response }, { cancelRefetch: true })

      // The app never counts as stable in between.
      expect(tasks.removals).toEqual([{ state: jasmine.anything(), held: 1 }])

      response.next(1)
      response.complete()

      expect(tasks.held).toBe(0)
      expect(tasks.removals.length).toBe(2)
    })

    it('has the refetch asked for during a first load take its own before the load lets go', () => {
      const { query, tasks } = createQuery<number>()
      const load = new Subject<number>()

      query.fetch({ queryFn: () => load })
      query.refetch({ queryFn: () => new Subject<number>() }, { by: 'client' })

      load.next(1)
      load.complete()

      // The app never counts as stable in between: the load lets go of its
      // task, with its data in, once the refetch holds one.
      expect(tasks.removals).toEqual([
        { state: jasmine.objectContaining({ data: 1 }), held: 1 },
      ])
    })

    it('has the refetch asked for during a first load that fails take its own before the load lets go', () => {
      const { query, tasks } = createQuery<number>()
      const load = new Subject<number>()
      const refetch = jasmine
        .createSpy('refetch')
        .and.returnValue(new Subject<number>())

      query.fetch({ queryFn: () => load })
      query.refetch({ queryFn: refetch }, { by: 'client' })

      expect(refetch).not.toHaveBeenCalled()

      load.error(new Error('down'))

      // The app never counts as stable in between.
      expect(refetch).toHaveBeenCalledTimes(1)
      expect(tasks.removals).toEqual([{ state: jasmine.anything(), held: 1 }])
    })
  })

  describe('setData', () => {
    it('writes data and marks the query successful', () => {
      const { query } = createQuery<number>()

      query.setData(5)

      expect(query.state().data).toBe(5)
      expect(query.state().status).toBe('success')
      expect(query.state().dataUpdatedAt).toBeGreaterThan(0)
    })
  })

  describe('setData with explicit updatedAt (initialData)', () => {
    it('seeds success state with the given updatedAt', () => {
      const { query } = createQuery<number>()

      query.setData(1, { updatedAt: 0 })

      expect(query.state().status).toBe('success')
      expect(query.state().data).toBe(1)
      expect(query.state().dataUpdatedAt).toBe(0)
    })

    it('is immediately stale when seeded with updatedAt 0', () => {
      const { query } = createQuery<number>()

      query.setData(1, { updatedAt: 0 })

      // updatedAt 0 → stale for any finite staleTime → background refetch.
      expect(query.shouldFetch(1000)).toBe(true)
    })
  })

  describe('invalidate / shouldFetch', () => {
    it('fetches while pending', () => {
      const { query } = createQuery<number>()

      expect(query.shouldFetch(Infinity)).toBe(true)
    })

    it('does not fetch fresh successful data within staleTime', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      expect(query.shouldFetch(Infinity)).toBe(false)
    })

    it('fetches again once invalidated', () => {
      const { query } = createQuery<number>()

      query.setData(1)
      query.invalidate()

      expect(query.state().isInvalidated).toBe(true)
      expect(query.shouldFetch(Infinity)).toBe(true)
    })

    it('fetches again once data is stale', fakeAsync(() => {
      const { query } = createQuery<number>()

      query.setData(1)
      tick(50)
      expect(query.shouldFetch(10)).toBe(true)
    }))

    it('fetches when the last fetch errored', () => {
      const { query } = createQuery<number>()

      query.fetch({ queryFn: () => throwError(() => new Error('boom')) })

      expect(query.state().status).toBe('error')
      expect(query.shouldFetch(Infinity)).toBe(true)
    })

    it('stays marked when the attempt that lands started before the invalidation', () => {
      const { query } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({ queryFn: () => response })
      query.invalidate()
      response.next(1)
      response.complete()

      expect(query.state().data).toBe(1)
      expect(query.state().isInvalidated).toBe(true)
      expect(query.shouldFetch(Infinity)).toBe(true)
    })

    it('stays marked when the response lands over a write made after the invalidation', () => {
      const { query } = createQuery<number>()
      const response = new Subject<number>()

      query.fetch({ queryFn: () => response })
      query.invalidate()
      // The write clears the mark, but the response replaces the write, and
      // it may have been read before the change.
      query.setData(5)

      expect(query.state().isInvalidated).toBe(false)

      response.next(1)
      response.complete()

      expect(query.state().data).toBe(1)
      expect(query.state().isInvalidated).toBe(true)
    })
  })

  describe('observers and gc', () => {
    it('counts observers', () => {
      const { query } = createQuery<number>()
      const first = stubObserver()
      const second = stubObserver()

      query.addObserver(first)
      query.addObserver(second)
      expect(query.observerCount).toBe(2)

      query.removeObserver(first)
      expect(query.observerCount).toBe(1)
    })

    it('counts an observer once, however often it is added', () => {
      const { query } = createQuery<number>()
      const observer = stubObserver()

      query.addObserver(observer)
      query.addObserver(observer)
      expect(query.observerCount).toBe(1)
    })

    it('ignores removing an observer it does not have', () => {
      const { query } = createQuery<number>()

      query.addObserver(stubObserver())
      query.removeObserver(stubObserver()) // never added
      expect(query.observerCount).toBe(1)
    })

    it('cancels an Observable fetch in flight when the last observer leaves', () => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      const response = new Subject<number>()

      query.addObserver(observer)
      query.fetch({ queryFn: () => response })
      query.removeObserver(observer)

      // Unsubscribed, so an HttpClient request would be aborted.
      expect(response.observed).toBe(false)
      expect(query.state().status).toBe('pending')
      expect(query.state().fetchStatus).toBe('idle')
    })

    it('lets a promise fetch in flight land when the last observer leaves', fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()

      query.addObserver(observer)
      query.fetch({ queryFn: () => Promise.resolve(1) })
      query.removeObserver(observer)

      // Its request runs to the end anyway.
      expect(query.state().fetchStatus).toBe('fetching')

      tick()

      expect(query.state().status).toBe('success')
      expect(query.state().data).toBe(1)
    }))

    it('goes by the request of the last attempt when the last observer leaves', fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      const response = deferred<number>()

      // The first attempt's Observable fails, and the retry sends the promise
      // of a caller that joined meanwhile.
      query.addObserver(observer)
      query.fetch({
        queryFn: () => throwError(() => new Error('down')),
        retry: 1,
        retryDelay: 10,
      })
      query.fetch({ queryFn: () => response.promise })
      tick(10)
      query.removeObserver(observer)
      response.resolve(2)
      flushMicrotasks()

      expect(query.state().data).toBe(2)
    }))

    it("doesn't try a promise fetch again once its last observer left", fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      const error = new Error('down')
      const response = deferred<number>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(response.promise)

      query.addObserver(observer)
      query.fetch({ queryFn, retry: 3, retryDelay: 10 })
      query.removeObserver(observer)
      response.reject(error)
      flushMicrotasks()

      // It fails at once, with no wait for a retry.
      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          error,
          fetchStatus: 'idle',
        }),
      )

      tick(100)

      expect(queryFn).toHaveBeenCalledTimes(1)
    }))

    it('ends a promise fetch with its error when the wait for a retry is over, if its last observer left during the wait', fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      const error = new Error('down')
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => Promise.reject(error))

      query.addObserver(observer)
      query.fetch({ queryFn, retry: 3, retryDelay: 100 })
      tick(50)
      query.removeObserver(observer)

      expect(query.state().fetchStatus).toBe('fetching')

      tick(50)

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(query.state()).toEqual(
        jasmine.objectContaining({
          status: 'error',
          error,
          fetchFailureCount: 1,
          fetchStatus: 'idle',
        }),
      )
    }))

    it('tries a promise fetch again once someone joins it after its last observer left', fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      const response = deferred<number>()
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValues(response.promise, Promise.resolve(2))

      query.addObserver(observer)
      query.fetch({ queryFn, retry: 1, retryDelay: 10 })
      query.removeObserver(observer)
      query.fetch({ queryFn })
      response.reject(new Error('down'))
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(2)
      expect(query.state().data).toBe(2)
    }))

    it('tries a later fetch again as usual after one its last observer left', fakeAsync(() => {
      const { query } = createQuery<number>()
      const observer = stubObserver()
      // Lands, then fails, then lands.
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() =>
          queryFn.calls.count() === 2
            ? Promise.reject(new Error('down'))
            : Promise.resolve(queryFn.calls.count()),
        )

      query.addObserver(observer)
      query.fetch({ queryFn, retry: 1, retryDelay: 10 })
      query.removeObserver(observer)
      flushMicrotasks()
      query.fetch({ queryFn, retry: 1, retryDelay: 10 })
      tick(10)

      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(query.state().data).toBe(3)
    }))

    it('removes a query nothing uses gcTime after it is created', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      tick(999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('schedules gc removal when the last observer leaves', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)
      const observer = stubObserver()

      query.addObserver(observer)

      query.removeObserver(observer)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1000)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('removes immediately when gcTime is 0 and the last observer leaves', fakeAsync(() => {
      const { query, cache } = createQuery<number>(0)
      const observer = stubObserver()

      query.addObserver(observer)

      query.removeObserver(observer)
      tick(0)

      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('schedules gc for an orphaned setData write (no observers)', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      query.setData(1) // no observer → orphaned, must still be collected

      tick(1000)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('does not gc a setData write while it has observers', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      query.addObserver(stubObserver())

      query.setData(1)

      tick(1000)
      expect(cache.remove).not.toHaveBeenCalled()
    }))

    it('never removes a query whose gcTime is Infinity, or more than a timer can hold', async () => {
      // A browser runs a timer it can't hold at once. fakeAsync doesn't mimic
      // the browser here, hence real timers.
      for (const gcTime of [Infinity, 2 ** 31]) {
        const { query, cache } = createQuery<number>(gcTime)
        const observer = stubObserver()

        query.addObserver(observer)
        query.removeObserver(observer)
        query.setData(1)
        await new Promise((resolve) => setTimeout(resolve, 20))

        expect(cache.remove).not.toHaveBeenCalled()
      }
    })

    it('never removes a query whose gcTime grows to Infinity, or more than a timer can hold, during a countdown', async () => {
      for (const gcTime of [Infinity, 2 ** 31]) {
        const { query, cache } = createQuery<number>(30)

        query.updateGcTime(gcTime)
        await new Promise((resolve) => setTimeout(resolve, 60))
        expect(cache.remove).not.toHaveBeenCalled()
      }
    })

    it('cancels a scheduled gc when an observer returns', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)
      const observer = stubObserver()

      query.addObserver(observer)
      query.removeObserver(observer)

      tick(500)
      query.addObserver(stubObserver())
      tick(1000)

      expect(cache.remove).not.toHaveBeenCalled()
    }))

    it('keeps the longest gcTime it was given', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)
      const observer = stubObserver()

      query.updateGcTime(60_000)
      query.updateGcTime(500)
      query.addObserver(observer)
      query.removeObserver(observer)

      tick(59_999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('treats a negative gcTime as 0', fakeAsync(() => {
      const { query, cache } = createQuery<number>(-1)
      const observer = stubObserver()

      query.addObserver(observer)
      query.removeObserver(observer)
      tick(0)

      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('lets the next gcTime replace a NaN one', fakeAsync(() => {
      const { query, cache } = createQuery<number>(NaN)
      const observer = stubObserver()

      query.updateGcTime(1000)
      query.addObserver(observer)
      query.removeObserver(observer)

      tick(999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('keeps a query whose gcTime turns NaN during a countdown, until the next gcTime starts it over', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      query.updateGcTime(NaN)
      tick(5000)
      expect(cache.remove).not.toHaveBeenCalled()

      query.updateGcTime(2000)
      tick(1999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('keeps a query while a fetch of it is in flight, and removes it gcTime after the fetch lands', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)
      const response = new Subject<number>()

      query.setData(1)
      tick(500)
      query.fetch({ queryFn: () => response })
      tick(700)
      expect(cache.remove).not.toHaveBeenCalled()

      response.next(2)
      response.complete()
      tick(999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('removes a query nobody observes gcTime after a fetch of it fails', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)
      const response = new Subject<number>()

      query.fetch({ queryFn: () => response })
      tick(500)
      response.error(new Error('down'))
      tick(999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it('removes a query nobody observes gcTime after a fetch of it is cancelled', fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      query.fetch({ queryFn: () => new Subject<number>() })
      tick(1500)
      query.cancel()
      tick(999)
      expect(cache.remove).not.toHaveBeenCalled()

      tick(1)
      expect(cache.remove).toHaveBeenCalledWith(query)
    }))

    it("doesn't put off gc when there's no fetch to cancel", fakeAsync(() => {
      const { query, cache } = createQuery<number>(1000)

      query.setData(1)
      tick(600)
      query.cancel()
      tick(400)

      expect(cache.remove).toHaveBeenCalledWith(query)
    }))
  })

  describe('refetchIfActive', () => {
    it('fetches nothing while no observer wants the query fetched', () => {
      const { query } = createQuery<number>()

      expect(query.refetchIfActive()).toBeUndefined()

      query.addObserver(stubObserver())
      expect(query.refetchIfActive()).toBeUndefined()
      expect(query.state().fetchStatus).toBe('idle')
    })

    it('fetches as the first observer that wants the query fetched says', () => {
      const { query } = createQuery<number>()
      const first = jasmine.createSpy('first').and.returnValue(of(1))
      const second = jasmine.createSpy('second').and.returnValue(of(2))

      query.addObserver(stubObserver())
      query.addObserver(activeObserver(first))
      query.addObserver(activeObserver(second))
      query.refetchIfActive()

      expect(first).toHaveBeenCalledTimes(1)
      expect(second).not.toHaveBeenCalled()
    })

    it('stops asking an observer once it is removed', () => {
      const { query } = createQuery<number>()
      const first = jasmine.createSpy('first').and.returnValue(of(1))
      const second = jasmine.createSpy('second').and.returnValue(of(2))
      const leaving = activeObserver(first)

      query.addObserver(leaving)
      query.addObserver(activeObserver(second))
      query.removeObserver(leaving)
      query.refetchIfActive()

      expect(first).not.toHaveBeenCalled()
      expect(second).toHaveBeenCalledTimes(1)
    })

    it('replaces a fetch in flight while the query has data', () => {
      const { query } = createQuery<number>()
      const inFlight = new Subject<number>()

      query.setData(1)
      query.addObserver(activeObserver(() => of(2)))
      query.fetch({ queryFn: () => inFlight })
      query.refetchIfActive()

      // The fetch in flight may predate the change: a new one takes over.
      expect(inFlight.observed).toBe(false)
      expect(query.state().data).toBe(2)
    })
  })

  describe('onFocus / onOnline', () => {
    it('refetches stale data with the first observer that wants it', () => {
      const { query } = createQuery<number>()
      const off = jasmine.createSpy('off').and.returnValue(of(1))
      const on = jasmine.createSpy('on').and.returnValue(of(2))

      query.setData(0, { updatedAt: 0 })
      query.addObserver(stubObserver())
      query.addObserver(activeObserver(off, { refetchOnWindowFocus: false }))
      query.addObserver(activeObserver(on))

      query.onFocus()

      expect(off).not.toHaveBeenCalled()
      expect(on).toHaveBeenCalledTimes(1)
      expect(query.state().data).toBe(2)
    })

    it('lets the first observer that wants it decide how', () => {
      const { query } = createQuery<number>()
      const first = jasmine.createSpy('first').and.returnValue(of(1))
      const second = jasmine.createSpy('second').and.returnValue(of(2))

      query.setData(0, { updatedAt: 0 })
      query.addObserver(activeObserver(first))
      query.addObserver(activeObserver(second))

      query.onFocus()

      expect(first).toHaveBeenCalledTimes(1)
      expect(second).not.toHaveBeenCalled()
    })

    it("doesn't refetch data still fresh for the observer's staleTime", () => {
      const { query } = createQuery<number>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      query.setData(0)
      query.addObserver(activeObserver(queryFn, { staleTime: Infinity }))

      query.onFocus()
      query.onOnline()

      expect(queryFn).not.toHaveBeenCalled()
    })

    it("refetches fresh data too when the observer says 'always'", () => {
      const { query } = createQuery<number>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      query.setData(0)
      query.addObserver(
        activeObserver(queryFn, {
          staleTime: Infinity,
          refetchOnWindowFocus: 'always',
        }),
      )

      query.onFocus()

      expect(queryFn).toHaveBeenCalledTimes(1)
    })

    it('refetches data whose last refetch failed, fresh or not', () => {
      const { query } = createQuery<number>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(2))

      query.setData(1)
      query.fetch({ queryFn: () => throwError(() => new Error('down')) })

      expect(query.state().status).toBe('error')
      expect(query.state().data).toBe(1)

      query.addObserver(activeObserver(queryFn, { staleTime: Infinity }))
      query.onFocus()

      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(query.state().data).toBe(2)
    })

    it("doesn't ask its observers while a fetch is in flight", () => {
      const { query } = createQuery<number>()
      const observer = activeObserver(() => of(2))
      const fetchOptions = spyOn(observer, 'fetchOptions').and.callThrough()

      query.fetch({ queryFn: () => new Subject<number>() })
      query.addObserver(observer)

      query.onFocus()
      query.onOnline()

      expect(fetchOptions).not.toHaveBeenCalled()
      expect(query.state().fetchStatus).toBe('fetching')
    })

    it('goes by refetchOnWindowFocus on focus and by refetchOnReconnect on reconnect', () => {
      const { query } = createQuery<number>()
      const queryFn = jasmine.createSpy('queryFn').and.returnValue(of(1))

      query.setData(0, { updatedAt: 0 })
      query.addObserver(
        activeObserver(queryFn, {
          refetchOnWindowFocus: false,
          refetchOnReconnect: true,
        }),
      )

      query.onFocus()
      expect(queryFn).not.toHaveBeenCalled()

      query.onOnline()
      expect(queryFn).toHaveBeenCalledTimes(1)
    })
  })

  describe('structuralSharing', () => {
    // An observer that merges data written by hand as `sharing` says, or has
    // no say: undefined, as while its options throw.
    function sharingObserver(
      sharing: ReturnType<QuerySubscriber<number>['structuralSharing']>,
    ): QuerySubscriber<number> {
      return {
        fetchOptions: () => null,
        refetchOptions: () => null,
        asksFor: () => true,
        fetches: () => true,
        structuralSharing: () => sharing,
        onReset: () => undefined,
      }
    }

    it('is that of the first observer with a say, false included', () => {
      const { query } = createQuery<number>()

      query.addObserver(sharingObserver(undefined))
      query.addObserver(sharingObserver(false))
      query.addObserver(sharingObserver(true))

      expect(query.structuralSharing()).toBe(false)
    })

    it('is that of the fetch the data came from when no observer has a say', () => {
      const { query } = createQuery<number>()
      const merge = (_oldData: number | undefined, newData: number): number =>
        newData

      query.fetch({ queryFn: () => of(1), structuralSharing: merge })
      query.addObserver(sharingObserver(undefined))

      expect(query.structuralSharing()).toBe(merge)
    })
  })
})
