import { type Injector, computed } from '@angular/core'

import { infiniteQueryBehavior, pageParamFor } from './infinite-query-behavior'
import { fetchArgsOf } from './query'
import { createQueryObserver, whenFetched } from './query-observer'
import { statusCheck } from './status-check'
import type {
  FetchDirection,
  InfiniteData,
  InfiniteQueryOptions,
  InfiniteQuerySignals,
  QueryKey,
} from './types'

/**
 * One observed infinite query: its reactive result, whose data is what select
 * gives, or the pages without one, and a `destroy()` that ends the
 * observation.
 *
 * @internal
 */
export interface InfiniteQueryObserver<TData, TError> {
  result: InfiniteQuerySignals<TData, TError>
  destroy: () => void
}

/**
 * Observes an infinite query: a query whose data is its pages (see
 * createQueryObserver). Every fetch made on its behalf, whoever starts it,
 * gets them as infiniteQueryBehavior says, with the page options it reads
 * from the live options as it starts.
 *
 * @internal
 */
export function createInfiniteQueryObserver<
  TPage,
  TError,
  TSelected,
  TPageParam,
>(
  optionsFn: () => InfiniteQueryOptions<
    TPage,
    TError,
    TSelected,
    QueryKey,
    TPageParam
  >,
  injector: Injector,
): InfiniteQueryObserver<InfiniteData<TPage, TPageParam> | TSelected, TError> {
  const { result, destroy, state, options, asObserver } = createQueryObserver<
    InfiniteData<TPage, TPageParam>,
    TError,
    TPage,
    TSelected,
    InfiniteQueryOptions<TPage, TError, TSelected, QueryKey, TPageParam>
  >(optionsFn, injector, (options) => ({
    ...fetchArgsOf(options),
    behavior: infiniteQueryBehavior(options),
  }))

  // Fetches the page after the last one, or the one before the first, on
  // behalf of this observer. While the query holds no pages, it fetches the
  // first one, or waits for the load in flight. A fetch already in flight is
  // waited for, whatever it is, and no page is added: asking for one next to
  // a refetch would mix pages read before it with pages read after. With no
  // page to add, nothing is fetched. The promise settles as refetch()'s does
  // (see whenFetched).
  const fetchPage = (
    direction: FetchDirection,
    throwOnError?: boolean,
  ): ReturnType<
    InfiniteQuerySignals<
      InfiniteData<TPage, TPageParam> | TSelected,
      TError
    >['fetchNextPage']
  > => {
    const fetched = asObserver(({ q, options, args, by }) => {
      const { data, fetchStatus } = q.state()

      if (
        data === undefined ||
        data.pages.length === 0 ||
        fetchStatus === 'fetching'
      ) {
        return q.fetch(args, { by })
      }

      return pageParamFor(direction, options, data) == null
        ? Promise.resolve(data)
        : q.fetch({ ...args, direction }, { by })
    })

    return whenFetched(fetched, result, throwOnError)
  }

  // Whether there's a page to add, read from the pages the query holds, not
  // from placeholder data, as in TanStack.
  const hasPage = (direction: FetchDirection) =>
    computed(() => {
      const { data } = state()

      return (
        data !== undefined && pageParamFor(direction, options(), data) != null
      )
    })

  // Which way the fetch in flight adds a page, or the one that failed, as
  // the query records it for every component showing it (see
  // QueryState.fetchMeta).
  const fetchDirection = computed(() => state().fetchMeta?.fetchMore?.direction)
  const isFetchingPage = (direction: FetchDirection) =>
    computed(
      () =>
        state().fetchStatus === 'fetching' && fetchDirection() === direction,
    )
  const isFetchPageError = (direction: FetchDirection) =>
    computed(() => state().status === 'error' && fetchDirection() === direction)
  const isFetchingNextPage = isFetchingPage('forward')
  const isFetchingPreviousPage = isFetchingPage('backward')
  const isFetchNextPageError = isFetchPageError('forward')
  const isFetchPreviousPageError = isFetchPageError('backward')

  return {
    result: {
      ...result,
      isPending: statusCheck(result.isPending),
      // A fetch of a page, and its failure, have signals of their own: these
      // two are about a refetch of the list.
      isRefetching: computed(
        () =>
          result.isRefetching() &&
          !isFetchingNextPage() &&
          !isFetchingPreviousPage(),
      ),
      isRefetchError: computed(
        () =>
          result.isRefetchError() &&
          !isFetchNextPageError() &&
          !isFetchPreviousPageError(),
      ),
      fetchNextPage: (options) => fetchPage('forward', options?.throwOnError),
      fetchPreviousPage: (options) =>
        fetchPage('backward', options?.throwOnError),
      hasNextPage: hasPage('forward'),
      hasPreviousPage: hasPage('backward'),
      isFetchingNextPage,
      isFetchingPreviousPage,
      isFetchNextPageError,
      isFetchPreviousPageError,
    },
    destroy,
  }
}
