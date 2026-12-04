import type { Provider } from '@angular/core'

/**
 * Identifies the kind of a {@link QueryClientFeature}. Each `with*` helper's
 * return type names the kind, such as
 * `QueryClientFeature<QueryClientFeatureKind.DefaultOptions>` for
 * {@link withDefaultOptions}.
 */
export enum QueryClientFeatureKind {
  DefaultOptions,
  Hydration,
  QueryCache,
  MutationCache,
}

/**
 * An opaque feature passed to {@link provideQueryClient}. Create one with a
 * `with*` helper such as {@link withDefaultOptions} rather than constructing it
 * directly; the `ɵ`-prefixed members are internal.
 */
export interface QueryClientFeature<
  K extends QueryClientFeatureKind = QueryClientFeatureKind,
> {
  ɵkind: K
  ɵproviders: Provider[]
}

/** @internal */
export function queryClientFeature<K extends QueryClientFeatureKind>(
  kind: K,
  providers: Provider[],
): QueryClientFeature<K> {
  return { ɵkind: kind, ɵproviders: providers }
}
