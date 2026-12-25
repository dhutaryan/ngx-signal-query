import type {
  DataTag,
  DefaultError,
  DefinedInitialDataOptions,
  QueryKey,
  QueryOptions,
  WithoutSelect,
} from './types'

/**
 * Identity helper that defines a typed, reusable set of {@link QueryOptions}.
 *
 * Returns the options unchanged at runtime, but anchors type inference so the
 * same definition can be handed to {@link injectQuery}, {@link injectQueries}
 * and {@link QueryClient.query} without re-declaring generics, and its
 * `queryKey` reused wherever the key is needed, such as
 * {@link QueryClient.invalidateQueries}. The key carries the data type (see
 * {@link DataTag}): {@link QueryClient.getQueryData} and
 * {@link QueryClient.setQueryData} take the type from it, with no generic to
 * write. Options whose `initialData` always seeds the query keep that in their
 * type (see {@link DefinedInitialDataOptions}), so a query made of the
 * definition has `data()` of the type `TData`. Keeping query definitions in a
 * service (rather than inline) makes them easy to reuse and unit-test.
 *
 * @typeParam TData - Type of the data resolved by `queryFn`.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 * @param options - The {@link QueryOptions} to define.
 * @returns The same `options`, typed, with a key that carries the data type:
 *   a {@link DefinedInitialDataOptions}, since `initialData` always seeds the
 *   query.
 *
 * @example
 * ```ts
 * // In a service:
 * todos() {
 *   return queryOptions({
 *     queryKey: ['todos'],
 *     queryFn: () => this.http.get<Todo[]>('/api/todos'),
 *   })
 * }
 *
 * // In a component:
 * readonly todos = injectQuery(() => this.#queries.todos())
 * ```
 */
export function queryOptions<
  TData,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: WithoutSelect<
    DefinedInitialDataOptions<TData, TError, TData, TQueryKey>
  >,
): DefinedInitialDataOptions<TData, TError, TData, DataTag<TQueryKey, TData>>

// Any other options without a select. It repeats the JSDoc above, with its own
// @returns: an editor's parameter hints show the JSDoc of the signature they
// pick, and of no other. TypeScript types the callbacks in the options while
// it tries the first signature, so all four signatures have to type them
// alike.
/**
 * Identity helper that defines a typed, reusable set of {@link QueryOptions}.
 *
 * Returns the options unchanged at runtime, but anchors type inference so the
 * same definition can be handed to {@link injectQuery}, {@link injectQueries}
 * and {@link QueryClient.query} without re-declaring generics, and its
 * `queryKey` reused wherever the key is needed, such as
 * {@link QueryClient.invalidateQueries}. The key carries the data type (see
 * {@link DataTag}): {@link QueryClient.getQueryData} and
 * {@link QueryClient.setQueryData} take the type from it, with no generic to
 * write. Options whose `initialData` always seeds the query keep that in their
 * type (see {@link DefinedInitialDataOptions}), so a query made of the
 * definition has `data()` of the type `TData`. Keeping query definitions in a
 * service (rather than inline) makes them easy to reuse and unit-test.
 *
 * @typeParam TData - Type of the data resolved by `queryFn`.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 * @param options - The {@link QueryOptions} to define.
 * @returns The same `options`, typed, with a key that carries the data type.
 *
 * @example
 * ```ts
 * // In a service:
 * todos() {
 *   return queryOptions({
 *     queryKey: ['todos'],
 *     queryFn: () => this.http.get<Todo[]>('/api/todos'),
 *   })
 * }
 *
 * // In a component:
 * readonly todos = injectQuery(() => this.#queries.todos())
 * ```
 */
export function queryOptions<
  TData,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: WithoutSelect<QueryOptions<TData, TError, TData, TQueryKey>>,
): QueryOptions<TData, TError, TData, DataTag<TQueryKey, TData>>

// Options with a select, seeded and not: a query made of them shows what
// select gives. The JSDoc of these two signatures is about the select.
/**
 * Identity helper that defines a typed, reusable set of {@link QueryOptions}
 * with a `select`: a query made of the definition shows what `select` makes of
 * the query's data, such as a part of it, a count, or the rows that pass a
 * filter.
 *
 * The definition's key carries the type of the query's data, which the cache
 * holds, not that of what `select` gives (see {@link DataTag}):
 * {@link QueryClient.getQueryData} and {@link QueryClient.setQueryData} read
 * and write the data itself.
 *
 * @typeParam TQueryFnData - Type of the data resolved by `queryFn`.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TData - Type of what `select` gives.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 * @param options - The {@link QueryOptions} to define.
 * @returns The same `options`, typed, with a key that carries the data type:
 *   a {@link DefinedInitialDataOptions}, since `initialData` always seeds the
 *   query.
 *
 * @example
 * ```ts
 * // In a service, next to the definition of the list:
 * openCount() {
 *   return queryOptions({
 *     ...this.todos(),
 *     select: (todos) => todos.filter((todo) => !todo.done).length,
 *   })
 * }
 *
 * // In a component:
 * readonly openCount = injectQuery(() => this.#queries.openCount())
 * ```
 */
export function queryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: DefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
): DefinedInitialDataOptions<
  TQueryFnData,
  TError,
  TData,
  DataTag<TQueryKey, TQueryFnData>
>

/**
 * Identity helper that defines a typed, reusable set of {@link QueryOptions}
 * with a `select`: a query made of the definition shows what `select` makes of
 * the query's data, such as a part of it, a count, or the rows that pass a
 * filter.
 *
 * The definition's key carries the type of the query's data, which the cache
 * holds, not that of what `select` gives (see {@link DataTag}):
 * {@link QueryClient.getQueryData} and {@link QueryClient.setQueryData} read
 * and write the data itself.
 *
 * @typeParam TQueryFnData - Type of the data resolved by `queryFn`.
 * @typeParam TError - Type of the error thrown by `queryFn`.
 * @typeParam TData - Type of what `select` gives.
 * @typeParam TQueryKey - Type of `queryKey`, which `queryFn` gets the key
 *   with.
 * @param options - The {@link QueryOptions} to define.
 * @returns The same `options`, typed, with a key that carries the data type.
 *
 * @example
 * ```ts
 * // In a service, next to the definition of the list:
 * openCount() {
 *   return queryOptions({
 *     ...this.todos(),
 *     select: (todos) => todos.filter((todo) => !todo.done).length,
 *   })
 * }
 *
 * // In a component:
 * readonly openCount = injectQuery(() => this.#queries.openCount())
 * ```
 */
export function queryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: QueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): QueryOptions<TQueryFnData, TError, TData, DataTag<TQueryKey, TQueryFnData>>

// One implementation for all four signatures: they differ only in their types.
export function queryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: QueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): QueryOptions<TQueryFnData, TError, TData, DataTag<TQueryKey, TQueryFnData>> {
  // Only the type changes: the key now carries the data type.
  return options as QueryOptions<
    TQueryFnData,
    TError,
    TData,
    DataTag<TQueryKey, TQueryFnData>
  >
}
