import {
  type NgZone,
  type PendingTasks,
  type Signal,
  signal,
} from '@angular/core'
import {
  catchError,
  concat,
  concatMap,
  defer,
  EMPTY,
  endWith,
  from,
  ignoreElements,
  map,
  merge,
  of,
  take,
  tap,
  throwIfEmpty,
  type Observable,
} from 'rxjs'

import type { MutationCache, MutationCacheNotifyEvent } from './mutation-cache'
import type { MutationCacheCallbacks } from './mutation-cache-callbacks'
import type { MutationScopes, ScopeTurn } from './mutation-scopes'
import { countFailure, retryer } from './retryer'
import type {
  DefaultError,
  MutationMeta,
  RetryDelayValue,
  RetryValue,
  StatusCheck,
} from './types'
import { deferred, isPromiseLike } from './utils'
import { requestOutsideZone } from './zone'

/**
 * Lifecycle status of a mutation: not yet run, pending (running, hooks
 * included, or waiting for its turn in its scope), succeeded, or failed.
 */
export type MutationStatus = 'idle' | 'pending' | 'success' | 'error'

/**
 * Names a mutation, the way a query key names a query: an array, from broad
 * to specific, such as `['todos', 'update']`. Filters match runs by it (see
 * {@link MutationFilters}).
 */
export type MutationKey = readonly unknown[]

/**
 * The queue that a mutation sends its writes through: runs whose scopes have
 * the same `id` send them one after another (see {@link MutationOptions}).
 */
export type MutationScope = {
  /** Names the queue, such as `todo-1` for the writes of one todo. */
  id: string
}

/**
 * Selects the runs of mutations by their key and status.
 * {@link injectMutationState} takes it whole; {@link injectIsMutating} and
 * `isMutating()` take it without `status`, since they count pending runs.
 */
export type MutationFilters = {
  /**
   * Match the runs whose key starts with this key, or, with `exact`, equals
   * it. A run without a key doesn't match.
   */
  mutationKey?: MutationKey
  /** Require an exact key match instead of a prefix match. */
  exact?: boolean
  /** Match runs in this status. */
  status?: MutationStatus
}

/**
 * The state of one run of a mutation: an item that
 * {@link injectMutationState} lists without `select`, the `state` a cache
 * callback gets, and the source of what the signals of
 * {@link injectMutation} show for its latest run.
 */
export type MutationState<
  TData = unknown,
  TError = DefaultError,
  TVariables = unknown,
  TContext = unknown,
> = {
  /** The run's {@link MutationStatus}. */
  status: MutationStatus
  /**
   * Whether the run waits for its turn in its scope (see
   * {@link MutationOptions}): it's `'pending'`, and its write isn't sent yet.
   * If it fails before its turn comes, this stays `true` for its hooks.
   */
  isPaused: boolean
  /** Data the run resolved with, or `undefined`. */
  data: TData | undefined
  /** Error the run failed with, or `null`. */
  error: TError | null
  /** Variables of the `mutate()` call that started the run. */
  variables: TVariables | undefined
  /** Value returned by `onMutate` for the run, or what its promise resolved to. */
  context: TContext | undefined
  /** Number of consecutive failures in the run. */
  failureCount: number
  /** Error of the run's most recent failure, or `null`. */
  failureReason: TError | null
  /** Timestamp (ms) when the run was submitted; `0` if never. */
  submittedAt: number
}

/**
 * What a run's write came to: its data, or the error it failed with. A
 * success also clears the failed attempts that came before it.
 */
type Outcome<TData, TError> =
  | {
      status: 'success'
      data: TData
      error: null
      failureCount: 0
      failureReason: null
    }
  | { status: 'error'; data: undefined; error: TError }

/**
 * Configuration for a mutation, passed to {@link injectMutation} /
 * {@link mutationOptions}. The hooks fire in order: `onMutate` →
 * (`onSuccess` | `onError`) → `onSettled`. The value returned by `onMutate`
 * is passed as `context` to the later hooks — handy for rollback.
 *
 * A hook may return a promise: the next step waits for it, and the mutation
 * stays pending until the last hook is done. A hook that fails doesn't change
 * the outcome: its error goes to the app's `ErrorHandler`, once, and the
 * hooks after it still run. Only a failing `onMutate` fails the mutation,
 * before the write is sent.
 */
export type MutationOptions<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TContext = unknown,
> = {
  /**
   * Performs the write; receives `mutate()`'s argument. Returns
   * `Observable`/`Promise`. With zone.js, it runs outside Angular's zone, as
   * `HttpClient` sends its requests, and the hooks run where `mutate()` was
   * called from: in the zone for a click handler.
   */
  mutationFn: (variables: TVariables) => Observable<TData> | Promise<TData>
  /**
   * Names the mutation, so that filters, such as those
   * {@link injectIsMutating} and {@link injectMutationState} take, can pick
   * out its runs (see {@link MutationFilters}). Each run keeps the key the
   * options give when `mutate()` is called.
   *
   * A key that changes, such as one with an input in it on a page that the
   * router keeps for the next item, resets the mutation the way `reset()`
   * does: the signals go back to `'idle'`, and a run in flight goes on and
   * fires its hooks. The callbacks passed to a `mutate()` aren't called if,
   * once its run is done, the options give another key than the call was
   * made under. A mutation without a key is never reset this way.
   */
  mutationKey?: MutationKey
  /**
   * Puts the mutation's writes in a queue: runs whose scopes have the same
   * `id` send theirs one after another, in the order of their `mutate()`
   * calls, whichever component or service makes the calls. Each waits until
   * the run before it is done, hooks included; a run that fails lets the next
   * one go. Without a scope, a write goes out at once.
   *
   * Only the write waits: `onMutate` runs at once, so an optimistic update
   * shows as the user acts. A run that waits is `'pending'`, with `isPaused`
   * true. `mutationFn` is called when its turn comes, so what it writes
   * should come from its variables: a signal it reads may have changed by
   * then.
   *
   * A run that waits goes out in its turn even if its component is destroyed
   * meanwhile. The client's `clear()` cancels it: it fails with a
   * {@link CancelledError}, and its write is never sent.
   *
   * Neither `mutationFn` nor a hook may wait for a later write of the same
   * scope: that write waits for this run to be done, so both would wait
   * forever.
   */
  scope?: MutationScope
  /** Retry policy. Defaults to no retry (writes are not idempotent). */
  retry?: RetryValue<TError>
  /** Delay between retries. See {@link RetryDelayValue}. */
  retryDelay?: RetryDelayValue<TError>
  /**
   * Runs before `mutationFn`; what it returns becomes `context` (e.g. for
   * optimistic rollback). If it returns a promise, the write waits for it,
   * and `context` is what it resolves to. If it fails, the mutation fails
   * without sending the write.
   */
  onMutate?: (
    variables: TVariables,
  ) => Promise<TContext | undefined> | TContext | undefined
  /** Runs after a successful `mutationFn`. If it returns a promise, `onSettled` waits for it. */
  onSuccess?: (
    data: TData,
    variables: TVariables,
    context: TContext | undefined,
  ) => Promise<unknown> | unknown
  /**
   * Runs after a failed `mutationFn` or `onMutate`, or once the client's
   * `clear()` cancels the run while it waits for its turn (see `scope`). If it
   * returns a promise, `onSettled` waits for it.
   */
  onError?: (
    error: TError,
    variables: TVariables,
    context: TContext | undefined,
  ) => Promise<unknown> | unknown
  /**
   * Runs after success or error — for cleanup that should happen either way.
   * If it returns a promise, the mutation stays pending until it settles.
   */
  onSettled?: (
    data: TData | undefined,
    error: TError | null,
    variables: TVariables,
    context: TContext | undefined,
  ) => Promise<unknown> | unknown
  /**
   * What the app's cache callbacks, or the `select` of
   * {@link injectMutationState}, need to know about the mutation, such as
   * the queries to invalidate once it succeeds (see
   * {@link withMutationCache}). The library itself doesn't read it. Its type
   * is the `mutationMeta` that the app declares on {@link Register}, if it
   * does.
   */
  meta?: MutationMeta
}

/**
 * {@link MutationOptions} as the client fills them in (see
 * `QueryClient.defaultMutationOptions`): `retry` and `retryDelay` are always
 * set by the mutation, the app's defaults or the built-in ones.
 *
 * @internal
 */
export type DefaultedMutationOptions<TData, TError, TVariables, TContext> =
  MutationOptions<TData, TError, TVariables, TContext> & {
    retry: RetryValue<TError>
    retryDelay: RetryDelayValue<TError>
  }

/**
 * A run of a mutation, as a cache callback (see {@link withMutationCache}),
 * the `select` of {@link injectMutationState} and a cache event (see
 * {@link QueryClient.mutationEvents}) get it: its state when they're called,
 * still `'pending'` while the hooks run, and the `meta` and `mutationKey` of
 * its options.
 *
 * Left out, the error type is {@link DefaultError}, as for a mutation that
 * names none, and the other types are `unknown`. The callbacks and the events
 * get every run typed that way, whatever its mutation's own types are, and so
 * does `select`, unless its parameter names other types.
 */
export type MutationSnapshot<
  TData = unknown,
  TError = DefaultError,
  TVariables = unknown,
  TContext = unknown,
> = {
  /**
   * The run's state when the callback, `select` or the event's subscriber is
   * called.
   */
  readonly state: Readonly<MutationState<TData, TError, TVariables, TContext>>
  /** The `meta` of the mutation's options, if they have one. */
  readonly meta: MutationMeta | undefined
  /** The `mutationKey` of the mutation's options, if they have one. */
  // Optional, unlike meta, so that a snapshot that an app's test builds by
  // hand needs none (see Mutation#snapshot for the one that the callbacks,
  // select and the events get).
  readonly mutationKey?: MutationKey
}

/**
 * Callbacks for one call of `mutate()` or `mutateAsync()`, passed as its
 * second argument: the component's own reaction to that write, such as
 * closing a dialog. Each takes what the mutation's own hook of the same name
 * takes (see {@link MutationOptions}).
 *
 * They're called once the run is done: after the callbacks of
 * {@link withMutationCache} and the mutation's own hooks, with the outcome
 * already in the signals, and before the promise of `mutateAsync()` settles.
 * Every call gets its own, with its own outcome, also one that a later call or
 * `reset()` came after. None of them is called if, once the run is done, the
 * mutation's host, the component or service where {@link injectMutation} ran,
 * is destroyed, or the options give another `mutationKey` than the call was
 * made under (see {@link MutationOptions}); the mutation's own hooks still run.
 * Nothing waits for a promise one returns. What one throws, or what such a
 * promise rejects with, goes to the app's `ErrorHandler`: the outcome and the
 * other callbacks stay as they are.
 */
export type MutateOptions<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TContext = unknown,
> = {
  /** Called with the data, the variables and the context. */
  onSuccess?: (
    data: TData,
    variables: TVariables,
    context: TContext | undefined,
  ) => unknown
  /** Called with the error, the variables and the context. */
  onError?: (
    error: TError,
    variables: TVariables,
    context: TContext | undefined,
  ) => unknown
  /**
   * Called with the data and `null`, or with `undefined` and the error, then
   * the variables and the context.
   */
  onSettled?: (
    data: TData | undefined,
    error: TError | null,
    variables: TVariables,
    context: TContext | undefined,
  ) => unknown
}

// What mutate() and mutateAsync() take: the variables, and the callbacks of
// the call. The variables can be left out when undefined fits them, such as
// for a mutationFn whose parameter is optional. Not exported, so that the
// API docs don't list it as a type of its own.
type MutateArgs<TData, TError, TVariables, TContext> =
  undefined extends TVariables
    ? [
        variables?: TVariables,
        options?: MutateOptions<TData, TError, TVariables, TContext>,
      ]
    : [
        variables: TVariables,
        options?: MutateOptions<TData, TError, TVariables, TContext>,
      ]

/** Reactive result returned by {@link injectMutation}; state fields are signals. */
export type MutationResult<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TContext = unknown,
> = {
  /**
   * Triggers the mutation with the given variables. A second argument adds
   * callbacks for this call alone (see {@link MutateOptions}). A failed write
   * doesn't throw: it shows in the signals. If the options function throws,
   * this throws its error before anything is sent. The variables can be left
   * out when `undefined` fits them, such as for a `mutationFn` whose parameter
   * is optional.
   */
  mutate: (...args: MutateArgs<TData, TError, TVariables, TContext>) => void
  /**
   * Triggers the mutation as `mutate()` does, and returns a promise of that
   * run: it resolves with the data once the last hook is done, or rejects
   * with the error once `onError` and `onSettled` are. The callbacks passed
   * as a second argument are called before it settles, and nothing waits for
   * a promise they return. Unlike `mutate()`, a failure nobody catches
   * surfaces as an unhandled rejection, as with any async call. If the
   * options function throws, this throws its error at once, as `mutate()`
   * does, rather than returning a rejected promise.
   */
  mutateAsync: (
    ...args: MutateArgs<TData, TError, TVariables, TContext>
  ) => Promise<TData>
  /**
   * Resets the state to `idle`. It forgets the result and doesn't stop the
   * request: a run in flight finishes and fires its hooks and the callbacks
   * of its call, and one that waits for its turn in its scope still goes out.
   */
  reset: () => void
  /** Data from the last successful run, or `undefined`. */
  data: Signal<TData | undefined>
  /** Error from the last failed run, or `null`. */
  error: Signal<TError | null>
  /** Variables from the most recent `mutate()` call. */
  variables: Signal<TVariables | undefined>
  /**
   * What `onMutate` returned for the latest run, or what its promise resolved
   * to: `undefined` until then, and after `reset()` or a key change.
   */
  context: Signal<TContext | undefined>
  /** Current {@link MutationStatus}. */
  status: Signal<MutationStatus>
  /** Whether the mutation has not been run yet. */
  isIdle: Signal<boolean>
  /**
   * Whether the mutation is running, its hooks included, or waits for its
   * turn in its scope. Narrows `variables()` where it's `true` (see
   * {@link StatusCheck}).
   */
  isPending: StatusCheck<
    MutationResult<TData, TError, TVariables, TContext>,
    { status: 'pending'; variables: TVariables }
  >
  /**
   * Whether the latest run waits for its turn in its scope (see
   * {@link MutationOptions}): its write isn't sent yet.
   */
  isPaused: Signal<boolean>
  /**
   * Whether the last run succeeded. Narrows `data()` and `variables()` where
   * it's `true` (see {@link StatusCheck}).
   */
  isSuccess: StatusCheck<
    MutationResult<TData, TError, TVariables, TContext>,
    { status: 'success'; data: TData; variables: TVariables }
  >
  /**
   * Whether the last run failed. Narrows `error()` and `variables()` where it's
   * `true` (see {@link StatusCheck}).
   */
  isError: StatusCheck<
    MutationResult<TData, TError, TVariables, TContext>,
    { status: 'error'; error: TError; variables: TVariables }
  >
  /** Consecutive failures in the current run. */
  failureCount: Signal<number>
  /** Error of the most recent failure, or `null`. */
  failureReason: Signal<TError | null>
  /**
   * Timestamp (ms) when `mutate()` started the latest run, before `onMutate`:
   * `0` before the first run, and after `reset()` or a key change.
   */
  submittedAt: Signal<number>
}

/** @internal */
export function getInitialState<
  TData,
  TError,
  TVariables,
  TContext,
>(): MutationState<TData, TError, TVariables, TContext> {
  return {
    status: 'idle',
    isPaused: false,
    data: undefined,
    error: null,
    variables: undefined,
    context: undefined,
    failureCount: 0,
    failureReason: null,
    submittedAt: 0,
  }
}

/**
 * What a mutation is created with.
 *
 * @internal
 */
export type MutationConfig<TData, TError, TVariables, TContext> = {
  mutationId: number
  options: DefaultedMutationOptions<TData, TError, TVariables, TContext>
  /**
   * The cache it lives in, which it only reaches to remove itself from once
   * it's done and nobody observes it, and to tell the cache's subscribers of
   * its changes.
   */
  cache: Pick<MutationCache, 'remove' | 'emit'>
  /** The queues of the scopes, which a run with a scope takes its turn in. */
  scopes: Pick<MutationScopes, 'join'>
  /**
   * The app's pending tasks: each run holds one until its last hook is done.
   */
  pendingTasks: Pick<PendingTasks, 'add'>
  /** Angular's zone, which its writes stay out of. */
  zone: Pick<NgZone, 'run' | 'runOutsideAngular'>
  /** Hands the error of a failing hook to the app's ErrorHandler. */
  reportError: (error: unknown) => void
  /** The app's callbacks for every mutation, which run before its own hooks. */
  callbacks: MutationCacheCallbacks
}

/**
 * How a write changes a run's state, as the cache's `updated` event tells it
 * (see MutationCacheNotifyEvent).
 */
type MutationChange = Extract<
  MutationCacheNotifyEvent,
  { type: 'updated' }
>['action']['type']

/** @internal */
export class Mutation<
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TContext = unknown,
> {
  readonly mutationId: number

  readonly #state =
    signal<MutationState<TData, TError, TVariables, TContext>>(
      getInitialState(),
    )

  // `state` must follow `#state`: a public field can't precede the private
  // field it reads during initialization (field init order).
  // eslint-disable-next-line @typescript-eslint/member-ordering
  readonly state = this.#state.asReadonly()

  #observers = 0
  readonly #options: DefaultedMutationOptions<
    TData,
    TError,
    TVariables,
    TContext
  >

  readonly #cache: Pick<MutationCache, 'remove' | 'emit'>
  readonly #scopes: Pick<MutationScopes, 'join'>
  readonly #pendingTasks: Pick<PendingTasks, 'add'>
  readonly #zone: Pick<NgZone, 'run' | 'runOutsideAngular'>
  readonly #reportError: (error: unknown) => void
  readonly #callbacks: MutationCacheCallbacks

  constructor({
    mutationId,
    options,
    cache,
    scopes,
    pendingTasks,
    zone,
    reportError,
    callbacks,
  }: MutationConfig<TData, TError, TVariables, TContext>) {
    this.mutationId = mutationId
    this.#options = options
    this.#cache = cache
    this.#scopes = scopes
    this.#pendingTasks = pendingTasks
    this.#zone = zone
    this.#reportError = reportError
    this.#callbacks = callbacks
  }

  /** The key of the run's options, which filters match it by. */
  get mutationKey(): MutationKey | undefined {
    return this.#options.mutationKey
  }

  get observerCount(): number {
    return this.#observers
  }

  addObserver(): void {
    this.#observers++
    this.#cache.emit({ type: 'observerAdded', mutation: this.snapshot() })
  }

  /**
   * Unlike a query, losing its last observer does not cancel a mutation: the
   * write has most likely reached the server already, so it must be allowed to
   * land and run its hooks. One that still waits for its turn in its scope
   * goes out too: the user asked for that write, and only clear() cancels it.
   * A mutation is only dropped from the cache once it has both settled and
   * been abandoned — whichever of the two happens last.
   */
  removeObserver(): void {
    if (this.#observers === 0) return

    this.#observers--
    // Reported before what the observer's leaving brings about: the run's
    // removal, once it's done.
    this.#cache.emit({ type: 'observerRemoved', mutation: this.snapshot() })

    this.#disposeIfDone()
  }

  /**
   * Runs the mutation once. `variables` are passed straight to `mutationFn`.
   * Returns a promise of the run, settled as the state is, once its last hook
   * is done: with the data, or with the error. `mutateCallbacks` gives the
   * callbacks passed to the mutate() call that started the run, or nothing
   * once they're no longer wanted: the run asks for them once its outcome is
   * in, and calls them before its promise settles.
   */
  execute(
    variables: TVariables,
    mutateCallbacks?: () =>
      | MutateOptions<TData, TError, TVariables, TContext>
      | undefined,
  ): Promise<TData> {
    const run = deferred<TData>()
    // One of the app's pending tasks, held until the last hook is done:
    // Angular counts the app as busy meanwhile, so a server render and
    // whenStable() wait for the run, whatever its mutationFn sends the write
    // with. A run that outlives its component holds it all the same.
    const removeTask = this.#pendingTasks.add()
    // Its place in the queue of its scope, taken before onMutate runs: the
    // writes go out in the order of the mutate() calls, however long each
    // onMutate takes.
    const turn = this.#scopes.join(this.#options.scope)

    this.#state.set({
      status: 'pending',
      isPaused: turn.wait !== undefined,
      data: undefined,
      error: null,
      variables,
      context: undefined,
      failureCount: 0,
      failureReason: null,
      submittedAt: Date.now(),
    })
    this.#emitUpdated('pending')

    // The outcome is fixed before the hooks that report it run: by the app's
    // onMutate, the mutation's own, the wait for its turn and then the write.
    // Either onMutate calls the write off when it fails, and so does clear()
    // while the run waits (see MutationScopes). A hook that fails after that
    // can't turn a write that went through into an error. The run stays
    // pending, and in the cache, until its last hook is done. Nothing stops
    // it once its write is sent: that has most likely reached the server (see
    // removeObserver), so clearing the cache only forgets the run then.
    awaitHook(() => this.#callbacks.onMutate?.(variables, this.snapshot()))
      .pipe(
        // Only the mutation's own onMutate makes the context.
        concatMap(() => awaitHook(() => this.#options.onMutate?.(variables))),
        tap((context) => {
          // No context from onMutate: the run hasn't changed.
          if (context === this.state().context) return

          this.#state.update((state) => ({ ...state, context }))
          this.#emitUpdated('pending')
        }),
        concatMap(() => this.#waitForTurn(turn)),
        concatMap(() => this.#request(variables)),
        map(
          (data): Outcome<TData, TError> => ({
            status: 'success',
            data,
            error: null,
            failureCount: 0,
            failureReason: null,
          }),
        ),
        catchError((error: TError) =>
          of<Outcome<TData, TError>>({
            status: 'error',
            data: undefined,
            error,
          }),
        ),
        concatMap((outcome) =>
          this.#runHooks(outcome, variables).pipe(endWith(outcome)),
        ),
      )
      .subscribe((outcome) => {
        this.#state.update((state) => ({
          ...state,
          ...outcome,
          // A run that failed before its turn came was still paused.
          isPaused: false,
          ...(outcome.status === 'error' && countFailure(state, outcome.error)),
        }))
        this.#emitUpdated(outcome.status)
        this.#disposeIfDone()
        // The signals show how it went by now, which the callbacks of the
        // call may read.
        this.#runMutateCallbacks(mutateCallbacks?.(), outcome, variables)

        if (outcome.status === 'success') {
          run.resolve(outcome.data)
        } else {
          run.reject(outcome.error)
        }

        // The run is done, so the next one of its scope may send its write.
        turn.end()

        // Last: whatever waits for the app to settle finds the outcome in.
        removeTask()
      })

    return run.promise
  }

  /**
   * What the app's callbacks, the `select` of {@link injectMutationState}
   * and the cache's subscribers get of the run: its current state, and the
   * meta and key of its options. A run without a key gets no `mutationKey`
   * field, so an app's test that compares a whole snapshot doesn't have to
   * list it.
   */
  snapshot(): MutationSnapshot {
    const { meta, mutationKey } = this.#options

    return {
      // The snapshot types the error as DefaultError (see MutationSnapshot):
      // the cast trusts whoever gets it to take this run's error, whatever its
      // type.
      state: this.state() as MutationState,
      meta,
      ...(mutationKey && { mutationKey }),
    }
  }

  /**
   * Waits for the run's turn in its scope, unless it's its turn already. Only
   * the write waits for it: onMutate has run by then.
   */
  #waitForTurn({ wait }: ScopeTurn): Observable<void> {
    if (!wait) return of(undefined)

    return wait.pipe(
      tap(() => {
        this.#state.update((state) => ({ ...state, isPaused: false }))
        this.#emitUpdated('pending')
      }),
    )
  }

  /** Sends the write, retrying as `retry` allows, and emits its data once. */
  #request(variables: TVariables): Observable<TData> {
    // Each attempt calls mutationFn afresh (a Promise is one-shot, so a retry
    // needs a new one) outside Angular's zone, and its outcome comes back to
    // where mutate() was called from (see requestOutsideZone): with zone.js,
    // what the write waits on mustn't keep the app from counting as stable,
    // and the hooks run where they would without this. The task the run holds
    // keeps the app busy until its last hook is done all the same.
    return retryer<TData, TError>({
      attempt: () =>
        requestOutsideZone(this.#zone, () =>
          this.#options.mutationFn(variables),
        ).pipe(take(1)),
      retry: this.#options.retry,
      retryDelay: this.#options.retryDelay,
      onFail: (failureCount, failureReason) => {
        this.#state.update((state) => ({
          ...state,
          failureCount,
          failureReason,
        }))
        this.#emitUpdated('failed')
      },
    }).pipe(
      throwIfEmpty(
        () => new Error('Mutation function completed without emitting a value'),
      ),
    )
  }

  /**
   * Runs the hooks that report an outcome, in order: onSuccess or onError,
   * then onSettled, the app's callback before the mutation's own hook of the
   * same name. A hook that returns a promise holds the next one until it
   * settles. One that fails is reported, and the next still runs.
   */
  #runHooks(
    outcome: Outcome<TData, TError>,
    variables: TVariables,
  ): Observable<never> {
    const { context } = this.state()
    // One snapshot serves all four hooks: the run's state doesn't change
    // until they're done, since the outcome is written after them.
    const mutation = this.snapshot()

    // The app's callbacks take the error typed DefaultError (see
    // MutationCacheConfig): the cast trusts them to take this run's error,
    // whatever its type.
    const forCallbacks = outcome as Outcome<TData, DefaultError>

    return concat(
      runHook(this.#reportError, () =>
        forCallbacks.status === 'success'
          ? this.#callbacks.onSuccess?.(
              forCallbacks.data,
              variables,
              context,
              mutation,
            )
          : this.#callbacks.onError?.(
              forCallbacks.error,
              variables,
              context,
              mutation,
            ),
      ),
      runHook(this.#reportError, () =>
        outcome.status === 'success'
          ? this.#options.onSuccess?.(outcome.data, variables, context)
          : this.#options.onError?.(outcome.error, variables, context),
      ),
      runHook(this.#reportError, () =>
        this.#callbacks.onSettled?.(
          forCallbacks.data,
          forCallbacks.error,
          variables,
          context,
          mutation,
        ),
      ),
      runHook(this.#reportError, () =>
        this.#options.onSettled?.(
          outcome.data,
          outcome.error,
          variables,
          context,
        ),
      ),
    )
  }

  /**
   * Calls the callbacks of the mutate() call that started the run, in order:
   * onSuccess or onError, then onSettled. Each is called once the one before
   * it returns: nothing waits for a promise one returns. One that fails is
   * reported, and the next is still called.
   */
  #runMutateCallbacks(
    callbacks: MutateOptions<TData, TError, TVariables, TContext> | undefined,
    outcome: Outcome<TData, TError>,
    variables: TVariables,
  ): void {
    if (!callbacks) return

    const { context } = this.state()

    // Not unsubscribed: it ends by itself, at once or, for a callback that
    // returns a promise, once that settles, so a rejection is still
    // reported. Unsubscribing wouldn't stop the promise, only lose its error.
    merge(
      runHook(this.#reportError, () =>
        outcome.status === 'success'
          ? callbacks.onSuccess?.(outcome.data, variables, context)
          : callbacks.onError?.(outcome.error, variables, context),
      ),
      runHook(this.#reportError, () =>
        callbacks.onSettled?.(outcome.data, outcome.error, variables, context),
      ),
    ).subscribe()
  }

  /**
   * A run nobody observes any more, and which is no longer pending, has
   * nothing left to report — drop it. Called from both ends, since the two
   * conditions can be met in either order: a superseded run may settle later,
   * and a settled run may be abandoned later.
   */
  #disposeIfDone(): void {
    if (this.#observers > 0) return
    if (this.state().status === 'pending') return
    // A run that clear() dropped is out already, and was reported then.
    if (!this.#cache.remove(this)) return

    this.#cache.emit({
      type: 'removed',
      mutation: this.snapshot(),
      reason: 'gc',
    })
  }

  /**
   * Tells the cache's subscribers that the run's state changed, and how, with
   * the run as it is now. A subscriber may call the client back, so a method
   * tells them once the run's state is as the change leaves it. What the
   * method does after that, such as dropping the run, allows for whatever
   * the subscriber did (see #disposeIfDone).
   */
  #emitUpdated(change: MutationChange): void {
    this.#cache.emit({
      type: 'updated',
      mutation: this.snapshot(),
      action: { type: change },
    })
  }
}

// Calls a hook and waits for the promise it returns, if any. Anything else
// it returns doesn't wait, so a run whose mutationFn emits synchronously
// still settles inside mutate().
function awaitHook<T>(hook: () => T | PromiseLike<T>): Observable<T> {
  return defer(() => {
    const result = hook()

    return isPromiseLike(result) ? from(result) : of(result)
  })
}

// Runs a hook or a callback that reports an outcome. Only its end matters:
// what it returns is dropped, and an error it throws goes to reportError,
// which hands it to the app's ErrorHandler and never throws: the run carries
// on.
function runHook(
  reportError: (error: unknown) => void,
  hook: () => unknown,
): Observable<never> {
  return awaitHook(hook).pipe(
    ignoreElements(),
    catchError((error: unknown) => {
      reportError(error)

      return EMPTY
    }),
  )
}
