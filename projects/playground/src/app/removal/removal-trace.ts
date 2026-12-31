import { Injectable, type Signal, signal } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import {
  type QueryKey,
  type QueryResult,
  type QueryState,
  injectQueryClient,
} from 'ngx-signal-query'
import { type Observable, map, timer } from 'rxjs'

/** How long the fake server takes to answer, in ms. */
export const LATENCY = 300

/** Older send times are dropped, so a long polling run doesn't grow without bound. */
const KEPT = 200

/**
 * One card's fake server and the record of what it got. Every response is a
 * new version, v1, v2, …, so the card can tell which request a component's
 * data came from. Each card provides its own. There's no network: a component
 * cut off from the cache can keep polling a query nobody else sees, and no
 * real API should get those.
 */
@Injectable()
export class RemovalTrace {
  /** Requests so far. */
  readonly total = signal(0)
  /** When the latest requests were sent, oldest first. */
  readonly sentAt = signal<readonly number[]>([])

  #version = 0

  /** Answers with the next version after LATENCY ms. One call is one request. */
  public request(): Observable<string> {
    this.total.update((total) => total + 1)
    this.sentAt.update((sentAt) => [...sentAt.slice(1 - KEPT), Date.now()])

    return timer(LATENCY).pipe(map(() => `v${++this.#version}`))
  }
}

/**
 * What the cache holds for the key, live: undefined while it has no entry.
 * The client's reads are snapshots, so this reads again on every change that
 * the cache reports.
 */
export function injectEntry(
  key: QueryKey,
): Signal<Readonly<QueryState> | undefined> {
  const client = injectQueryClient()

  return toSignal(
    client.queryEvents.pipe(map(() => client.getQueryState(key))),
    { initialValue: client.getQueryState(key) },
  )
}

/** What a component shows: its data, else whether it's loading. */
export function shown(result: QueryResult<string>): string {
  return result.data() ?? (result.isFetching() ? 'loading…' : '—')
}

/** What a cache entry holds, the way shown() puts it. */
export function held(state: QueryState): string {
  return (
    (state.data as string | undefined) ??
    (state.fetchStatus === 'fetching' ? 'loading…' : '—')
  )
}

/** held(), plus what the entry is doing: fetching, or marked invalidated. */
export function describe(state: QueryState): string {
  const busy =
    state.fetchStatus === 'fetching' && state.data !== undefined
      ? 'fetching'
      : null
  const marked = state.isInvalidated ? 'invalidated' : null

  return [held(state), busy, marked].filter(Boolean).join(' · ')
}
