import * as api from './public-api'

describe('public-api', () => {
  // A value that public-api.ts exports only as a type is still in the
  // typings, so the type tests pass, but the package's code leaves it out
  // and an app's import of it fails.
  it('exports exactly the values the package publishes', () => {
    expect(Object.keys(api).sort()).toEqual([
      'CancelledError',
      'QueryClient',
      'QueryClientFeatureKind',
      'infiniteQueryOptions',
      'injectInfiniteQuery',
      'injectIsFetching',
      'injectIsMutating',
      'injectMutation',
      'injectMutationState',
      'injectQueries',
      'injectQuery',
      'injectQueryClient',
      'keepPreviousData',
      'mutationOptions',
      'provideQueryClient',
      'queryOptions',
      'withDefaultOptions',
      'withHydration',
      'withMutationCache',
      'withQueryCache',
    ])
  })
})
