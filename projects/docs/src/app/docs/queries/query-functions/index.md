A query function is the thing that actually fetches. Its contract is small:

```ts
queryFn: (context: QueryFunctionContext) => Observable<TData> | Promise<TData>
```

It's called with the key of the query it fetches and an `AbortSignal`, `{ queryKey, signal }`, and returns either an `Observable` or a `Promise`. That's the whole interface. A function that needs neither can take no arguments, as most examples here do.

## Observables are first-class

`HttpClient` returns an `Observable`, so it plugs in directly — no `firstValueFrom`, no conversion:

```ts
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => this.#http.get<Todo[]>('/api/todos'),
}))
```

A `Promise` works just as well, so `fetch` or any promise-based SDK is fine too:

```ts
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: async () => {
    const response = await fetch('/api/todos')

    if (!response.ok) {
      throw new Error(`Request failed: ${response.status}`)
    }

    return (await response.json()) as Todo[]
  },
}))
```

Note the explicit status check in that example — see [Errors](/queries/query-functions#errors) below for why it's mandatory.

## Only the first value is used

A query is a **one-shot fetch**, not a subscription. Internally the result is piped through `take(1)`, so if your `Observable` emits more than once, only the **first** emission becomes the query data; the rest are ignored.

So don't hand a query a long-lived stream (a WebSocket, an interval): it won't keep the cache in sync, it'll just take the first value and unsubscribe. To keep data fresh, use [polling](/queries/polling) (`refetchInterval`) or write to the cache yourself with `setQueryData`.

Conversely, the `Observable` **must** produce a value. If it completes without emitting anything, the query fails with:

```
Query function for ["todos"] completed without emitting a value
```

This is the guard against a query silently sitting in `'success'` with no data.

## No data is `null`, not `undefined`

A query holds `undefined` while it has no data yet, so its function can't give `undefined` as data, from an `Observable` or a `Promise`. One that does fails the query with:

```
Query function for ["todo",3] produced undefined; return null for no data
```

As with an `Observable` that completes empty, the fetch isn't retried: the request went through, and another one would bring the same.

To say "there's nothing here", return `null`. A lookup that may miss is the usual case, since `find()` gives `undefined` for a missing row:

```ts
injectQuery(() => ({
  queryKey: ['todo', this.todoId()],
  queryFn: async () => {
    const todos = await this.#api.todos()

    return todos.find((todo) => todo.id === this.todoId()) ?? null
  },
}))
```

`HttpClient` itself gives `null` for an empty body, a `204` say, so returning its `Observable` as is never runs into this.

## Errors

A query fails when the `Observable` errors or the `Promise` rejects. Whatever was thrown lands in `error()` and the query moves to `status() === 'error'`.

**With `HttpClient` you get this for free** — it errors automatically on any non-2xx response, so a 404 or 500 becomes a failed query with no extra code.

**With `fetch` you don't.** `fetch` only rejects on network failure; an HTTP 404 or 500 resolves _successfully_. If you don't check the status yourself, an error the server sends as JSON gets cached as if it were valid data, and an HTML error page fails with a `SyntaxError` from `json()` rather than its status:

```ts
// ❌ a 404 or 500 with a JSON body lands in the cache as "successful" data
queryFn: () => fetch('/api/todos').then((r) => r.json())

// ✅ turn a bad status into a real error
queryFn: async () => {
  const response = await fetch('/api/todos')

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`)
  }

  return (await response.json()) as Todo[]
}
```

Failures are retried before the query settles into `'error'` — see the retry options for how to tune that.

## Typing errors

`error()` is typed `Error`, and so is the error that `retry`, `onError` and the other functions get, unless the query or mutation names another type. If your requests go through `HttpClient`, they fail with `HttpErrorResponse`: declare it once, and every query and mutation that names no error type has it.

```ts
// src/register.d.ts
import type { HttpErrorResponse } from '@angular/common/http'

declare module 'ngx-signal-query' {
  interface Register {
    defaultError: HttpErrorResponse
  }
}
```

Then `todos.error()?.status` compiles, and the functions that get the error get it typed too, such as `retry: (count, error) => error.status >= 500`, in the [default options](/query-client/default-options) and the [global callbacks](/query-client/global-callbacks) as well. A type argument written out still wins, such as in `injectQuery<Todo[], ApiError>(…)`. To make every place check what an error is before it reads it, declare `defaultError: unknown`, with `export {}` in place of the import.

Nothing checks the declared type at runtime. Whatever `queryFn` or `mutationFn` throws lands in `error()`, and the library's own errors are `Error`s, such as the one for a `queryFn` that gives `undefined`, or the `CancelledError` of a mutation that `clear()` cancels while it waits for its turn in its scope.

Keep the declaration in a `.d.ts` file under `src`, as above: an Angular CLI project's specs compile those, but not a `.ts` file that nothing imports. Such a project turns `skipLibCheck` on, so TypeScript doesn't check `.d.ts` files: a misspelt import there leaves the errors untyped instead of failing to compile.

## Cancellation: `Observable` or `Promise`

The library cancels an in-flight fetch by **unsubscribing** from it and aborting the `signal` it handed the query function. What that does depends on what `queryFn` returned:

- **`Observable`** — unsubscribing propagates all the way down, and `HttpClient` **aborts the actual HTTP request**. Nothing is left in flight.
- **`Promise` made with the signal** — the request is aborted with it, as `fetch()` aborts one it was given the signal for, and its result is ignored.
- **Any other `Promise`** — a promise can't be cancelled. Unsubscribing only means its result is ignored; the request still runs to completion.

```ts
injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: async ({ signal }) => {
    const response = await fetch('/api/todos', { signal })

    if (!response.ok) {
      throw new Error(`Request failed: ${response.status}`)
    }

    return (await response.json()) as Todo[]
  },
}))
```

So when no component shows a key any more (the last one showing it is destroyed, or its reactive key moves on), a fetch still running stops if it's an `Observable`, or if its query function read the `signal`: reading it tells the library that aborting it stops the request. Any other `Promise` fetch runs on, and its response is cached as usual: come back before the query is [removed](/query-client/caching), and the data shows at once. Until then it still counts as fetching, in `injectIsFetching()` too, and keeps the app busy: a server render and `whenStable()` wait for it. Nobody is left to want a failure tried again, though, so a failed attempt isn't retried, unless a component shows the key again before the fetch ends.

`refetch()` cancels a fetch in flight to start a fresh one, and so do `invalidateQueries()` and `refetchQueries()` for a query a component shows, and `fetchQuery()` with `cancelRefetch`; `cancelQueries()` and `removeQueries()` cancel it outright. Whatever `queryFn` returned, its signal is aborted then, and a promise's response is ignored. A query with no data yet is the exception to the first group: its fetch in flight lands, then a fresh one goes out, unless a retry of it already did after the call. So a first load that hangs isn't restarted that way: stop it with `cancelQueries()` first, or give the request a timeout.

So pick per query. To leave no requests behind (rapid typing in a search box, say), use `HttpClient` and its `Observable`, or hand `fetch()` the `signal`. To keep a response the user may come back for, return a promise and leave the `signal` alone, e.g. `lastValueFrom(this.#http.get(...))`. Don't wrap a promise in an `Observable` (`from(fetch(...))`): unsubscribing can't abort the request, and its response is thrown away. Return the promise itself.

Whichever it returns, each call should make a new request: a refetch or a retry calls `queryFn` again for data read then. One that hands out the same `Observable` every time may get nothing new: shared with `share()`, the refetch that follows a first load joins the request that is just answering, gets no value from it, and fails; replayed with `shareReplay(1)`, it answers with the response it already gave; a `Subject` that has completed ends the fetch without a value, and the fetch fails.

## Where do the variables come from?

Close over whatever you need. Since keys are reactive, a signal read inside both the key and the function keeps them in lockstep:

```ts
export class TodoComponent {
  readonly #http = inject(HttpClient)

  readonly todoId = signal(1)

  protected readonly todo = injectQuery(() => ({
    queryKey: ['todo', this.todoId()],
    queryFn: () => this.#http.get<Todo>(`/api/todos/${this.todoId()}`),
  }))
}
```

Which is exactly why the rule from [Query Keys](/queries/query-keys) matters: **every variable the query function reads must also appear in the key.** Miss one, and different data ends up sharing a cache entry.

Or read them from the key the function is handed, so the key is the only place they come from. Written `as const`, the key keeps the type of each element, so `id` below is a `number`:

```ts
protected readonly todo = injectQuery(() => ({
  queryKey: ['todo', this.todoId()] as const,
  queryFn: ({ queryKey: [, id] }) => this.#http.get<Todo>(`/api/todos/${id}`),
}))
```

Without `as const`, `queryKey` is typed as an array of whatever its elements are, here `(string | number)[]`.

Keep such a key to plain values, as [Query Keys](/queries/query-keys) asks: a query a [server render](/server-rendering) brings over hands its function the key as JSON brought it back, so a `Date` in it arrives as a string.

## Retries re-invoke the function

`queryFn` is called again on every retry attempt — it isn't invoked once and replayed. This is what makes retrying a `Promise` work at all (a promise is one-shot; retrying it would just hand back the same rejection), and it means your function should be safe to call more than once.

A retry calls the `queryFn` of an enabled component showing the key at that moment, when there is one, rather than always the one the fetch started with. With none, it calls that of the last `query()`, `infiniteQuery()` or `fetchQuery()` call that asked for the fetch: no component owns it, so it always fetches this key, and a component that joins the fetch later doesn't take its place. With no such call, it calls that of the component that asked last, as long as its options still ask for the key, disabled or not. A disabled component that didn't ask lends its function to no one. So the function of an `injectQuery` that reads an Angular signal when it runs, as the one in `TodoComponent` above does, isn't called for this key's retries once its options ask for another key, and neither is that of an `injectQueries` query once its key has left the list. With no function left that fetches the key, the retries stop: see [Query Retries](/queries/query-retries#when-nothing-shows-the-query-any-more).

## With zone.js

In an app with zone.js, `queryFn` runs outside Angular's zone, as `HttpClient` sends its own requests. Whatever it starts there, a timer, a socket or a library's own bookkeeping, doesn't keep the app from counting as stable. The query itself keeps the app busy until its data is in, so a server render and `whenStable()` still wait for it.

The data comes back into the zone when the fetch was asked for from there, by a component or a click handler, and shows as usual. Code that runs as part of the request runs outside the zone, though: an `HttpClient` interceptor, an operator in the `pipe` of what `queryFn` returns, a `.then` callback. A plain field set there doesn't show until something else runs change detection: show the query's data instead, or set a signal.

The same goes for `mutationFn`, and a mutation's hooks run where `mutate()` was called from: in the zone for a click handler.
