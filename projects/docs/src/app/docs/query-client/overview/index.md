The **query client** owns the cache. Every query and mutation reads and writes through it. An app sets one up at startup, and these docs assume it has just that one:

```ts
// app.config.ts
export const appConfig: ApplicationConfig = {
  providers: [provideHttpClient(), provideQueryClient()],
}
```

Most of the time you never touch it directly — `injectQuery` and `injectMutation` use it under the hood. You reach for it when you need to act on the cache **imperatively**: refresh data after some event, read or write a cached value by hand, throw a query away.

## Getting the client

Inject it anywhere in an injection context — a component, a service, a route guard:

```ts
import { injectQueryClient } from 'ngx-signal-query'

export class TodosComponent {
  readonly #client = injectQueryClient()
}
```

With that one client, it's the same instance everywhere, so a write in one place is visible everywhere else.

## What it can do

| Method | Purpose |
| --- | --- |
| `invalidateQueries(filters?)` | Mark queries stale so they refetch. See [Query Invalidation](/query-client/query-invalidation). |
| `refetchQueries(filters?)` | Refetch the queries on screen now, fresh or not. See [Query Invalidation](/query-client/query-invalidation#refetching-without-marking-refetchqueries). |
| `getQueryData(key)` | Read a cached value synchronously. See [Manual Cache Updates](/query-client/manual-cache-updates). |
| `getQueryState(key)` | Read a query's state synchronously: its status, data, error and when its data was last updated. See [Manual Cache Updates](/query-client/manual-cache-updates#more-than-the-data-getquerystate). |
| `setQueryData(key, updater)` | Write to the cache by hand. See [Manual Cache Updates](/query-client/manual-cache-updates). |
| `getQueriesData(filters)` / `setQueriesData(filters, updater)` | Read or write every cached query that the filters match. See [Manual Cache Updates](/query-client/manual-cache-updates#many-queries-at-once-setqueriesdata-and-getqueriesdata). |
| `cancelQueries(filters?)` | Cancel in-flight fetches. See [Cancellation & Removal](/query-client/cancellation-and-removal). |
| `removeQueries(filters?)` | Drop queries from the cache entirely. See [Cancellation & Removal](/query-client/cancellation-and-removal). |
| `clear()` | Empty the cache, mutations included, e.g. on logout. See [Cancellation & Removal](/query-client/cancellation-and-removal#clear--empty-the-cache). |
| `query(options)` | Fetch and cache a query as its definition says, e.g. to prefetch, and get the data. See [Manual Cache Updates](/query-client/manual-cache-updates#prefetching-query). |
| `infiniteQuery(options)` | The same for an infinite list, from its definition, and get the list. See [Infinite Queries](/queries/infinite-queries#prefetching). |
| `fetchQuery(key, queryFn, options?)` | The same, with the key, the query function and the options apart. See [Manual Cache Updates](/query-client/manual-cache-updates#without-a-definition-fetchquery). |
| `queryEvents` / `mutationEvents` | Every change to the queries or the mutations, as an `Observable`, to log, store or sync the cache. See [Global Callbacks](/query-client/global-callbacks#every-change-queryevents-and-mutationevents). |
| `getQueryCache()` / `getMutationCache()` | Deprecated: the caches are internal, and these go in 2.0. Use `getQueryState()` or `getQueriesData()` for a snapshot of the queries, `injectQuery` or `queryEvents` to follow them, and `injectMutationState()` or `mutationEvents` to follow the mutations. |

Each of these gets its own page in this section. Most of them take [filters](/query-client/filters) to pick which queries they act on — the same `queryKey` / `exact` matching that drives invalidation.

`invalidateQueries`, `refetchQueries`, `query`, `infiniteQuery` and `fetchQuery` return promises. Await one when what comes next needs the fresh data, or call it and move on: nothing has to wait for them, and a failed fetch nobody waits for only shows in the query.

## Calling it from an effect

The client's methods aren't reactive, so they're safe to call from an `effect()`. A call doesn't make the effect depend on the cache, on a query's state, or on what `queryFn` or an updater reads: the effect runs again only when a signal it reads itself changes. Prefetching the next page of a list, say:

```ts
export class TodosComponent {
  readonly #http = inject(HttpClient)
  readonly #client = injectQueryClient()

  protected readonly page = signal(1)

  protected readonly todos = injectQuery(() => ({
    queryKey: ['todos', this.page()],
    queryFn: () => this.#http.get<Todo[]>(`/api/todos?page=${this.page()}`),
    placeholderData: keepPreviousData,
  }))

  constructor() {
    // Runs again when page() changes, not when the prefetch fills the cache.
    effect(() => {
      const next = this.page() + 1

      this.#client.query({
        queryKey: ['todos', next],
        queryFn: () => this.#http.get<Todo[]>(`/api/todos?page=${next}`),
      })
    })
  }
}
```

Clicking to the next page then shows its rows at once, while they refetch in the background. A mutation's `mutate()`, `mutateAsync()` and `reset()`, and a query's `refetch()`, are just as safe in an effect.

The flip side: a read is a **snapshot**. `getQueryData()`, `getQueryState()`, `isFetching()` and `isMutating()` return the value as it is when you call them, and a template, a `computed` or an effect that calls them doesn't update when it changes. For state that updates, use `injectQuery` — with `enabled: false` if you only want to watch what's in the cache — and `injectIsFetching()` / `injectIsMutating()`, or `injectMutationState()` for the writes themselves.

## For loading indicators, prefer the signals

The client also exposes `isFetching()` and `isMutating()` as plain numbers, but for anything reactive use `injectIsFetching()` and `injectIsMutating()` instead — they return **signals** that update as requests come and go, so your template just reads them. See [Global Indicators](/query-client/global-indicators).

## A note on scope

There's one client per application, provided at the root, and the cache is global: that's the model these docs describe.
