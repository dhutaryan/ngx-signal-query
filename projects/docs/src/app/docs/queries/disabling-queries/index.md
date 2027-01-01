By default a query fetches as soon as it's created. `enabled: false` turns that off.

[Dependent Queries](/queries/dependent-queries) covers the case where you're waiting on another query. This page is about the rest: queries that shouldn't run yet, or shouldn't run automatically at all.

## What "disabled" actually means

With `enabled: false`, the query:

- **won't fetch** when the component is created;
- **won't refetch** when its key changes;
- **won't poll**, even with [`refetchInterval`](/queries/polling) set;
- **won't react to invalidation** — `invalidateQueries()` still marks it stale, but nothing is fetched until it's enabled again.

What it _keeps_:

- **its cached data**, if the key was already fetched before. A disabled query still reads the cache, so `data()` can be populated even though nothing runs.
- **`refetch()`** — see [below](/queries/disabling-queries#refetch-ignores-enabled).

It stays in `status() === 'pending'` while it has no data. Careful with that — see [`isPending` does not mean "loading"](/queries/dependent-queries#ispending-does-not-mean-loading).

`isEnabled()` reads the option: it's `false` while the query is disabled, even while `refetch()`, or another component that shows the key, fetches it. `isFetching()` tells you about that fetch.

## Lazy queries

The common case: don't fetch until the user has actually asked for something. A search box shouldn't hit the server with an empty term:

```ts
export class SearchComponent {
  readonly #http = inject(HttpClient)

  readonly term = signal('')

  protected readonly results = injectQuery(() => ({
    queryKey: ['search', this.term()],
    queryFn: () => this.#http.get<Result[]>(`/api/search?q=${this.term()}`),
    enabled: this.term().length > 2,
  }))
}
```

Nothing is fetched until the term is longer than two characters. Type more and it fetches; clear the box and it goes quiet again. Because `enabled` is reactive, that's the whole implementation.

Note that each term gets its own cache entry (it's in the key), so going back to a previous term shows its results instantly.

## `refetch()` ignores `enabled`

This is the part worth knowing: **`refetch()` fetches even when the query is disabled.** `enabled` governs _automatic_ fetching — mount, key changes, polling, invalidation. `refetch()` is an explicit instruction from you, and it always goes through.

That gives you fetch-on-demand: a query that never runs by itself, only when told to.

{% raw %}

```ts
export class ReportComponent {
  readonly #http = inject(HttpClient)

  protected readonly report = injectQuery(() => ({
    queryKey: ['report'],
    queryFn: () => this.#http.get<Report>('/api/report'),
    enabled: false, // never fetches on its own
  }))
}
```

```html
<button (click)="report.refetch()" [disabled]="report.isFetching()">
  Generate report
</button>

@if (report.isFetching()) {
  <p>Crunching…</p>
} @else {
  @if (report.data(); as data) {
    <p>Total: {{ data.total }}</p>
  }
}
```

{% endraw %}

Useful for anything expensive that shouldn't run unless asked — reports, exports, an "check availability" button.

## Holding a query back by its state

`enabled` also takes a function, which gets the query, its state included, and says whether the query may fetch on its own. Say a report that failed should stay failed until the user retries, rather than be fetched again by whatever comes next, such as focus, an invalidation or a poll:

```ts
export class ReportComponent {
  readonly #http = inject(HttpClient)

  protected readonly report = injectQuery(() => ({
    queryKey: ['report'],
    queryFn: () => this.#http.get<Report>('/api/report'),
    enabled: ({ state }) => state.status !== 'error',
  }))
}
```

The function is asked each time the query would fetch on its own: when a component starts showing it, on a key switch, on an invalidation, `refetchQueries()` or `resetQueries()`, on focus or reconnect, and at each poll. Its answer turning `true` fetches nothing by itself: a Retry button that calls `report.refetch()` loads the report once, and the success that turns the answer to `true` doesn't fetch it again. Options that turn it `true` still fetch stale data, as with a boolean. `isEnabled()` follows the answer, and polling stops while it's `false`.

A signal that the function reads doesn't start a fetch when it changes either. A condition that should fetch the moment it holds belongs in the options, outside the function: `enabled: this.ready() ? ({ state }) => state.status !== 'error' : false`.

## There is no pausing

TanStack Query has a separate notion of a _paused_ query: one that wants to run but can't, because the network is offline (`networkMode`). It shows up as a distinct `fetchStatus` of `'paused'`.

None of that exists here. There's no `networkMode`, and nothing waits for the network — a query with no connection simply fails and goes through the normal retry path. `fetchStatus()` is here, and its type has `'paused'`, but nothing sets it: it's `'fetching'` while a fetch is in flight and `'idle'` otherwise, as `isFetching()` is.

So `enabled` is the only lever: a query either may fetch, or it may not.
