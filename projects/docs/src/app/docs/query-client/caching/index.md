Every query lives in the cache under its key, and its life there is governed by **two independent clocks**. Almost every question about "why did it refetch?" or "why is my data gone?" comes down to mixing them up, so it's worth pinning them down.

- **`staleTime`** — how long data stays **fresh**. While fresh, the query won't refetch. It's about _when to refetch_ data someone is looking at.
- **`gcTime`** — how long **unused** data is **kept** after nobody's looking. When it runs out, the entry is deleted. It's about _when to forget_ data no one is looking at.

Freshness and retention. One decides refetching, the other decides deletion, and they don't affect each other.

## The lifecycle

Follow one query key through its whole life. [Defaults](/important-defaults): `staleTime: 0`, `gcTime: 5 minutes`.

1. **First mount.** A component does `injectQuery(() => todos())`. Nothing is cached, so the query fetches. The result is stored under `['todos']`, stamped with the time it arrived.

2. **A second mount, same key.** Another component injects the same query. It reads the **existing** cache entry — no second request. If the data is still fresh (within `staleTime`) it just renders; if it's stale, a background refetch runs while the cached data stays on screen. Either way, both components share one entry and one request.

3. **Both unmount.** The query now has **no observers**. It isn't deleted right away — the `gcTime` timer starts (5 minutes by default). The data is still there, just unwatched.

4. **A remount, within `gcTime`.** Someone injects the key again before the timer fires. The entry is still in the cache, so its data shows **instantly**, and the gc timer is cancelled. A background refetch runs if it's now stale.

5. **No remount, `gcTime` elapses.** The timer fires and the entry is removed. The next mount starts over from step 1 — a cold fetch.

A query **in use** is never garbage-collected: a component shows it, or a fetch of it is running. The clock only runs while neither is true.

## `staleTime` — freshness

`staleTime` is the window during which data is trusted without checking the server. Staleness is simply `now - fetchedAt >= staleTime`.

```ts
queryOptions({
  queryKey: ['todos'],
  queryFn: () => this.#http.get<Todo[]>('/api/todos'),
  staleTime: 30_000, // trust it for 30s; don't refetch on mount within that
})
```

The default is **`0`** — data is stale the instant it arrives. That's why, out of the box, a query refetches every time a new component mounts it, or the user comes back to the tab: it's never considered fresh. Turn that off by raising `staleTime`.

At the other end, **`Infinity`** means never stale: mounting, switching keys, refocusing the tab and reconnecting never refetch it. It refetches only when asked to: by `invalidateQueries()`, `refetch()`, `refetchQueries()`, `resetQueries()`, polling, or `refetchOnMount`, `refetchOnWindowFocus` or `refetchOnReconnect` set to `'always'`.

**`'static'`** goes further, for data that doesn't change while the app runs, such as a list of countries. Once the query has data, nothing refetches it on its own: not mounting, switching keys, refocusing or reconnecting, `'always'` included, nor `invalidateQueries()` or `refetchQueries()`, and a refetch of it that failed isn't tried again. An invalidation still marks it. `refetch()` and polling still fetch it, and a query with no data yet loads like any other.

`staleTime` can also be a function of the query, its key and state included, asked each time the freshness of its data is checked. It gives a number of ms or `'static'`, so the data can say how long it stays fresh. Say an order can't change once it's closed:

```ts
protected readonly order = injectQuery(() => ({
  queryKey: ['order', this.id()],
  queryFn: () => this.#http.get<Order>(`/api/orders/${this.id()}`),
  staleTime: ({ state }) => (state.data?.status === 'closed' ? 'static' : 10_000),
}))
```

`withDefaultOptions` takes both forms too.

Stale data isn't thrown away. A stale query still shows its cached data immediately and refetches in the background — you never stare at a blank screen waiting for a refresh.

## When a component starts showing a query

A component that starts showing a query refetches its data if it's stale, as in steps 2 and 4 above. Two options change that for the start alone; a key switch and options that turn `enabled` on still refetch stale data.

`refetchOnMount` decides for a query with data: `true`, the default, refetches stale data, `'always'` fresh data too, and `false` shows the data as it is, even data that `initialData` seeded or `invalidateQueries()` marked stale. Unlike a `staleTime`, it leaves refetching on focus and reconnect as it is. The usual case for `false` is a route whose resolver has just fetched the data:

```ts
// The route's resolver has awaited client.query(this.#queries.detail(id))
protected readonly todo = injectQuery(() => ({
  ...this.#queries.detail(this.id()),
  refetchOnMount: false,
}))
```

`retryOnMount` decides for a query that failed with no data: `true`, the default, tries again, and `false` leaves the error up until something else fetches the query, such as `refetch()`, an invalidation or the user coming back to the tab. A query with no data that hasn't failed loads whatever the two say.

Both also take a function of the query, its key and state included, asked when the component starts, and both can be set in [Default Options](/query-client/default-options).

## `gcTime` — retention

`gcTime` (garbage-collection time) is how long an entry survives **once nothing uses it**: no component shows it and no fetch of it is running. The timer starts when the last component showing it leaves, and is cancelled the moment one comes back. An entry no component has shown yet, prefetched with `query()` or written with `setQueryData`, runs on the same clock, from the moment its fetch lands or from the last write.

```ts
queryOptions({
  queryKey: ['todos'],
  queryFn: () => this.#http.get<Todo[]>('/api/todos'),
  gcTime: 10 * 60_000, // keep unused todos around for 10 minutes
})
```

The default is **5 minutes**. Raise it to keep data warm for slow back-and-forth navigation; lower it to free memory sooner. It has nothing to do with freshness — a query can be stale but still cached (so it renders instantly, then refetches), or fresh but collected (gone, because nobody looked at it for `gcTime`).

**`Infinity`** keeps unused data until you remove it with `removeQueries`. So does any value above about 24.8 days (2³¹−1 ms), the most a browser timer can hold.

When components showing the same query ask for different `gcTime`s, the **longest** one wins, and the query keeps it for as long as it stays in the cache. A component that sets none asks for the default, and so do `query()` and `infiniteQuery()` with a definition that sets none. So one component's shorter `gcTime` doesn't cut short a query that another component shows, or one that was prefetched. If a call asks for a longer time while a countdown is running, the countdown starts over with the longer time, even when the data is fresh and nothing is fetched. To shorten it everywhere, set it where the query is defined, in its `queryOptions`, or for the whole app.

On the server nothing is collected, whatever `gcTime` says: the cache lives as long as the app that renders the request. For what else a query does differently there, see [Important Defaults](/important-defaults#on-the-server).

## Setting the defaults

Set either per query, as above, or once for the whole app:

```ts
provideQueryClient(
  withDefaultOptions({
    queries: {
      staleTime: 60_000, // an app-wide "trust data for a minute"
      gcTime: 10 * 60_000,
    },
  }),
)
```

Per-query options always win over the defaults.

## Scroll restoration comes for free

Because a cached query renders **synchronously** on mount (its data is there before the first paint), returning to a screen within `gcTime` reconstructs it at its previous size — which is exactly what scroll restoration needs to land on the right spot.

There's nothing to configure on the library side. Just enable Angular's router scroll restoration:

```ts
provideRouter(
  routes,
  withInMemoryScrolling({
    scrollPositionRestoration: 'enabled',
    anchorScrolling: 'enabled',
  }),
)
```

Navigate away, come back, and the list is already there at full height with the scroll where you left it — then it quietly refetches if it went stale.

## The one thing people get wrong

`staleTime` and `gcTime` sound similar and do opposite jobs:

|                   | `staleTime`          | `gcTime`                   |
| ----------------- | -------------------- | -------------------------- |
| controls          | refetching           | deletion                   |
| applies to        | data being observed  | data nothing uses          |
| default           | `0` (always stale)   | `5 min`                    |
| "too low" symptom | refetches constantly | data evicted, cold reloads |

If a query refetches more than you expect, `staleTime` is your lever — not `gcTime`.
