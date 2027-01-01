// Type tests for the cache events, queryEvents and mutationEvents: compiled
// by `pnpm test:types`, never run.
import { expectTypeOf } from 'expect-type'
import { EMPTY, type Observable } from 'rxjs'
import type {
  MutationCacheNotifyEvent,
  MutationSnapshot,
  QueryCacheNotifyEvent,
  QueryClient,
  QuerySnapshot,
} from 'ngx-signal-query'

declare const client: QueryClient
declare const query: QuerySnapshot

// The streams

expectTypeOf(client.queryEvents).toEqualTypeOf<
  Observable<QueryCacheNotifyEvent>
>()
expectTypeOf(client.mutationEvents).toEqualTypeOf<
  Observable<MutationCacheNotifyEvent>
>()

// Through them, an app only listens: an Observable has no next(), and a
// stream of the client can't be replaced.
// @ts-expect-error -- an Observable has no next()
client.queryEvents.next({ type: 'added', query })
// @ts-expect-error -- a stream of the client can't be replaced
client.mutationEvents = EMPTY

// Query events

// These five, and no other.
expectTypeOf<QueryCacheNotifyEvent['type']>().toEqualTypeOf<
  'added' | 'removed' | 'updated' | 'observerAdded' | 'observerRemoved'
>()

client.queryEvents.subscribe((event) => {
  // Each holds the query as a snapshot. One stream serves every query, so
  // the data is unknown, and the error is an Error, the error type of a query
  // that names none.
  expectTypeOf(event.query).toEqualTypeOf<QuerySnapshot<unknown, Error>>()

  // Only a removed event says why.
  // @ts-expect-error -- the event may be another one
  void event.reason

  if (event.type === 'removed') {
    expectTypeOf(event.reason).toEqualTypeOf<'gc' | 'removeQueries' | 'clear'>()
  }

  // Only an updated event says how the state changed.
  // @ts-expect-error -- the event may be another one
  void event.action

  if (event.type === 'updated') {
    expectTypeOf(event.action.type).toEqualTypeOf<
      | 'fetch'
      | 'failed'
      | 'success'
      | 'error'
      | 'invalidate'
      | 'cancel'
      | 'reset'
    >()
  }

  // An event is read-only.
  // @ts-expect-error -- its type can't be changed
  event.type = 'added'
})

// Mutation events

expectTypeOf<MutationCacheNotifyEvent['type']>().toEqualTypeOf<
  'added' | 'removed' | 'updated' | 'observerAdded' | 'observerRemoved'
>()

client.mutationEvents.subscribe((event) => {
  // Each holds the run as a snapshot. One stream serves every mutation, so the
  // data, the variables and the context are unknown, and the error is an Error,
  // the error type of a mutation that names none.
  expectTypeOf(event.mutation).toEqualTypeOf<
    MutationSnapshot<unknown, Error, unknown, unknown>
  >()

  // @ts-expect-error -- the event may be another one than removed
  void event.reason

  if (event.type === 'removed') {
    expectTypeOf(event.reason).toEqualTypeOf<'gc' | 'clear'>()
  }

  // @ts-expect-error -- the event may be another one than updated
  void event.action

  if (event.type === 'updated') {
    expectTypeOf(event.action.type).toEqualTypeOf<
      'pending' | 'failed' | 'success' | 'error'
    >()
  }

  // @ts-expect-error -- its type can't be changed
  event.type = 'added'
})
