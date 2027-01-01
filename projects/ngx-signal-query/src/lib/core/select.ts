import { type Signal, computed, linkedSignal, untracked } from '@angular/core'

import type { Query } from './query'
import type { QueryOptions, QueryState, QueryStatus } from './types'
import { hashKey, replaceData } from './utils'

/**
 * The state of a query as a component shows it, while QueryState is the one
 * that the cache keeps: the data, which may be a placeholder or what the
 * component's select gave, and the status that goes with it.
 *
 * @internal
 */
export type ResultState<TData, TError> = {
  data: TData | undefined
  status: QueryStatus
  isPlaceholderData: boolean
  /** What select threw, if it did. */
  failure?: SelectFailure<TError>
}

// What select threw, and when, under the names that the query's own error has
// in its state.
type SelectFailure<TError> = { error: TError; errorUpdatedAt: number }

// What select gave when it last ran. After a run that threw, `failure` holds
// what it threw, and `value` is still that of the last run that didn't.
type Selection<TSelected, TError> = {
  value?: TSelected
  failure?: SelectFailure<TError>
}

/**
 * The select layer of an observer: runs the component's select on the data
 * that `resolved` holds, a placeholder included. `resultState` is what the
 * component shows then, and `resultError` the error: what select threw, or the
 * query's own. Without a select, `resultState` is `resolved`. Once
 * `forgetSelection` is called, for a reset of the query, a select that throws
 * no longer shows the last value that it gave.
 *
 * Purely presentational: the query keeps the data itself, and a select that
 * throws is an error of this component alone.
 *
 * select runs when the result is first read, and again once the data, the
 * function or a signal that the function read changes.
 *
 * @internal
 */
export function applySelect<TData, TError, TQueryFnData, TSelected>(
  options: Signal<
    Pick<
      QueryOptions<TData, TError, TSelected>,
      'queryKey' | 'select' | 'structuralSharing'
    >
  >,
  query: Signal<Query<TData, TError, TQueryFnData>>,
  resolved: Signal<ResultState<TData, TError>>,
  hasSelect: Signal<boolean>,
): {
  resultState: Signal<ResultState<TData | TSelected, TError>>
  resultError: Signal<
    Pick<QueryState<TData, TError>, 'error' | 'errorUpdatedAt'>
  >
  forgetSelection: () => void
} {
  // The function and the data it runs on, each memoized on its own: neither
  // other options nor an update of the query's state that leaves the data
  // alone runs select again.
  const select = computed(() => options().select)
  const data = computed(() => resolved().data)

  const selection = linkedSignal<
    { fn: ReturnType<typeof select>; input: TData | undefined },
    Selection<TSelected, TError> | undefined
  >({
    source: () => ({ fn: select(), input: data() }),
    computation: ({ fn, input }, previous) => {
      if (!fn || input === undefined) return undefined

      const last = previous?.value

      try {
        return {
          // Shares with the last value what didn't change, like the query does
          // with its data. A structuralSharing function takes that data, not
          // what select gives, so here it only means that sharing is on.
          value: replaceData<TSelected>(
            last?.value,
            fn(input),
            untracked(options).structuralSharing !== false,
          ),
        }
      } catch (error) {
        return {
          ...last,
          failure: { error: error as TError, errorUpdatedAt: Date.now() },
        }
      }
    },
  })

  // Whether the options are those of the observed query. Between a key change
  // and the run of the observer's key effect, they're already the next key's,
  // and the data is still that of the key before.
  const inStep = computed(
    () => hashKey(options().queryKey) === query().queryHash,
  )

  // The query whose data the last value of select was shown for, unset for a
  // placeholder and once the query is reset. Noted as the value is shown, not
  // as select runs: it doesn't run again when the next query shows the same
  // data, as with keepPreviousData.
  let shownFor: unknown

  // While the options are ahead of the query, this keeps what was shown: the
  // next key's select mustn't run on the data of the key before. Without data
  // there, such as after a reset, there's nothing to run it on, nor to keep.
  const resultState = linkedSignal<
    ResultState<TData | TSelected, TError> | undefined,
    ResultState<TData | TSelected, TError>
  >({
    source: () => {
      const now = resolved()

      if (!select()) return now
      if (!inStep()) return now.data === undefined ? now : undefined

      const selected = selection()

      if (!selected) return now

      if (!selected.failure) {
        shownFor = now.isPlaceholderData ? undefined : query()

        return { ...now, data: selected.value }
      }

      return {
        // The last value stays only if it was shown for this query's data, not
        // for another query's or for a placeholder.
        data: shownFor === query() ? selected.value : undefined,
        status: 'error',
        isPlaceholderData: false,
        failure: selected.failure,
      }
    },
    computation: (now, previous) =>
      now ??
      previous?.value ?? {
        data: undefined,
        status: 'pending',
        isPlaceholderData: false,
      },
  })

  // Without a select, this doesn't read `resultState`, which depends on the
  // options: they may read error() then, and so may their placeholderData
  // function. While the options throw, it's the query's own error.
  const resultError = computed(() => {
    const own = query().state()

    if (!hasSelect()) return own

    try {
      return resultState().failure ?? own
    } catch {
      return own
    }
  })

  return {
    resultState,
    resultError,
    forgetSelection: () => {
      shownFor = undefined
    },
  }
}
