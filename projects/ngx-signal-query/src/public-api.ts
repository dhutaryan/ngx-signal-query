/*
 * Public API Surface of ngx-signal-query
 *
 * Each name is listed: what a file exports only for the library's own use
 * stays out of the package. type-tests/public-api.ts checks that the
 * typings export every name, and public-api.spec.ts checks that the code
 * exports every value. A new name goes in their lists too.
 */

export { QueryClient } from './lib/core/query-client'
export { provideQueryClient } from './lib/core/provider'
export { injectQueryClient } from './lib/core/inject-query-client'
export type {
  DataTag,
  DefaultError,
  DefaultMutationOptions,
  DefaultOptions,
  DefaultQueryOptions,
  DefaultedQueryOptions,
  DefinedInfiniteQueryResult,
  DefinedInitialDataInfiniteOptions,
  DefinedInitialDataOptions,
  DefinedQueryResult,
  FetchDirection,
  FetchMeta,
  FetchStatus,
  GetNextPageParamFunction,
  GetPreviousPageParamFunction,
  InStatus,
  InfiniteData,
  InfinitePageOptions,
  InfiniteQueryFunction,
  InfiniteQueryFunctionContext,
  InfiniteQueryOptions,
  InfiniteQueryResult,
  InfiniteQuerySignals,
  InvalidateQueryFilters,
  MutationMeta,
  PlaceholderDataFunction,
  QueryBooleanOption,
  QueryFilters,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
  QueryMeta,
  QueryOptions,
  QueryResult,
  QuerySnapshot,
  QueryState,
  QueryStatus,
  RefetchIntervalValue,
  RefetchOnValue,
  RefetchOptions,
  Register,
  RetryDelayValue,
  RetryOnMountValue,
  RetryValue,
  StaleTimeValue,
  StatusCheck,
  StructuralSharingValue,
  Updater,
} from './lib/core/types'
export { injectQuery } from './lib/core/inject-query'
export { injectInfiniteQuery } from './lib/core/inject-infinite-query'
export { injectQueries } from './lib/core/inject-queries'
export type { InjectQueriesOptions } from './lib/core/inject-queries-types'
export { injectMutation } from './lib/core/inject-mutation'
export { injectIsFetching } from './lib/core/inject-is-fetching'
export { injectIsMutating } from './lib/core/inject-is-mutating'
export {
  injectMutationState,
  type MutationStateOptions,
} from './lib/core/inject-mutation-state'
export { queryOptions } from './lib/core/query-options'
export { infiniteQueryOptions } from './lib/core/infinite-query-options'
export { keepPreviousData } from './lib/core/keep-previous-data'
export { mutationOptions } from './lib/core/mutation-options'
export { CancelledError } from './lib/core/cancelled-error'
export type {
  MutateOptions,
  MutationFilters,
  MutationKey,
  MutationOptions,
  MutationResult,
  MutationScope,
  MutationSnapshot,
  MutationState,
  MutationStatus,
} from './lib/core/mutation'
export type { QueryCacheNotifyEvent } from './lib/core/query-cache'
export type { MutationCacheNotifyEvent } from './lib/core/mutation-cache'
export {
  QueryClientFeatureKind,
  type QueryClientFeature,
} from './lib/features/feature'
export { withDefaultOptions } from './lib/features/with-default-options'
export { withHydration } from './lib/features/with-hydration'
export {
  withQueryCache,
  type QueryCacheConfig,
} from './lib/features/with-query-cache'
export {
  withMutationCache,
  type MutationCacheConfig,
} from './lib/features/with-mutation-cache'
