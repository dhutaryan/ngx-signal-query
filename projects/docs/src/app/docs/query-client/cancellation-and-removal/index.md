Four more client methods act on the cache by force: one stops fetches, one deletes entries, one starts queries over, and one empties the whole cache. The first three take the same [filters](/query-client/filters) as everything else.

## `cancelQueries` — stop in-flight fetches

Cancels any fetch currently running for the matching queries. The **data stays** — cancelling only aborts the request, it doesn't touch what's already cached:

```ts
// Stop any in-flight refetch of the todo list
this.#client.cancelQueries({ queryKey: ['todos'] })
```

Because a query's `queryFn` is usually an `HttpClient` `Observable`, cancelling unsubscribes and the underlying HTTP request is genuinely aborted, and so is a `fetch()` made with the `signal` the query function is handed (see [Query Functions](/queries/query-functions#cancellation-observable-or-promise)). Afterwards `isFetching()` for those queries drops back to `false`. A promise made without the signal still runs to the end, but its response is ignored.

Each query goes back to how it was before the fetch started, or, for a refetch that replaced a fetch still in flight, before that fetch started. That shows when a query that failed was being tried again: it's back in `'error'` with the same `error()`, `failureCount()` and `failureReason()`, rather than stuck in a loading state with nothing in flight. What changed in the cache meanwhile stays: data written with `setQueryData`, along with the `failureCount()` and `failureReason()` that the fetch had reached at the write, and a stale mark from `invalidateQueries`, so the query still refetches the next time a component shows it.

The main use is guarding an optimistic update: cancel before you write to the cache, so a refetch already on its way can't land on top of your optimistic data and clobber it. That's covered in [Optimistic Updates](/mutations/optimistic-updates).

## `removeQueries` — delete entries

Removes matching queries from the cache **entirely** — data and all. Where invalidation keeps the data and refetches, removal throws it away:

```ts
// Forget everything under ['todos']
this.#client.removeQueries({ queryKey: ['todos'] })

// Forget one exact key
this.#client.removeQueries({ queryKey: ['todos', 5], exact: true })

// Forget every query
this.#client.removeQueries()
```

A component that shows one of those keys afterwards finds nothing cached: a cold fetch, with a loading state. A component already showing one keeps what it shows — removal refetches nothing — until something puts the key back in the cache: a refetch, data written with `setQueryData`, another component, its own polling, or its options function running again. From then on it shows what the cache holds again.

A component's options function runs again whenever a signal it reads changes, one of the component's inputs say, even if no option ends up different. After a removal, that's enough to bring the key back as one the component has never shown: a cold fetch with a loading state, unless `placeholderData` or `initialData` fills in; a disabled query shows no data and fetches nothing.

Reach for it when data should be **gone**, not merely refreshed, such as when leaving a feature area for good, to free memory you won't need again. On logout, empty the whole cache with [`clear()`](/query-client/cancellation-and-removal#clear--empty-the-cache) instead: it removes every query the same way, and forgets the mutations too.

For the everyday "this data changed, go get it again", you want [invalidation](/query-client/query-invalidation), not removal — removal throws the data away, invalidation refreshes it in place.

## `resetQueries` — start over

Puts matching queries back to how a new one starts, and loads the ones on screen again. Invalidation leaves the old data up until the new data lands. A reset takes it away at once, so the page shows its loading state, or its `placeholderData`:

```ts
protected async startOver(): Promise<void> {
  await this.#client.resetQueries({ queryKey: ['checkout'] })
  this.#router.navigate(['/checkout', 'cart'])
}
```

Reach for it when the old data mustn't stay on screen: a checkout that starts over, or a header that stays through an account switch.

A query that was reset has no data and no error, and its `isFetched()` is `false` again. If a component shows it with `initialData`, it gets that back, and a function there is called anew. Each query that an enabled component shows loads right away, once however many components show it. The rest load when a component next shows them or turns `enabled` on. What counts is `enabled` at the time of the call. So when the same handler has just signed the user out, a query that the sign-out turned off isn't fetched, and its component shows nothing.

A query that [depends on another one](/queries/dependent-queries) waits for it, as on its first load. So read the other one's data with `?.`: options that read `user.data()!.id` throw after a reset until the user is back. The promise doesn't wait for such a query. To wait for it too, ask for it with `query()`, which shares the component's fetch:

```ts
await this.#client.resetQueries({ queryKey: ['checkout'] })

const cart = this.#client.getQueryData(this.#queries.cart().queryKey)

if (cart) await this.#client.query(this.#queries.shipping(cart.id))
```

## `clear` — empty the cache

Removes every query, as `removeQueries()` with no filters does, and forgets every mutation. Reach for it on logout, so the next user never sees the previous one's cached data:

```ts
logout(): void {
  this.auth.clear()
  this.#client.clear()
}
```

Components on screen behave as after `removeQueries()`. One that stays on screen through the logout, such as a header, keeps what it shows. Put the user's id in the key of queries that belong to the user, and gate them with `enabled`: logging out disables them, so they show nothing, and the next user's data is fetched under its own key.

```ts
readonly profile = injectQuery(() => ({
  queryKey: ['profile', this.auth.userId()],
  queryFn: () => this.#api.profile(),
  enabled: this.auth.userId() !== null,
}))
```

A mutation still in flight isn't stopped. Its write has most likely reached the server, so it lands and runs its hooks, as when its component goes away, and a component showing it sees how it went. The callbacks passed to its `mutate()` run too, as long as the component that created the mutation is there and, for a mutation with a key, its options don't give another key by then. `injectIsMutating()` stops counting it at once, and `injectMutationState()` stops listing it, though the app counts as busy until it's done. That's what lets a logout mutation clear the cache from its own hook:

```ts
readonly logout = injectMutation(() => ({
  mutationFn: () => this.#api.logout(),
  onSuccess: () => {
    this.#client.clear()
    this.#router.navigate(['/login'])
  },
}))
```

A mutation that still waits for its turn in its [scope](/mutations/overview#writes-in-order-scope) hasn't sent anything, so it's cancelled: its write never goes out, and its `onError` and `onSettled` get a `CancelledError`. If your `onError` shows a message, let it [skip that error](/query-client/cancellation-and-removal#what-waiting-code-gets), or the login page says that a save failed.

A hook that runs after the clear and writes data into the cache puts that key back. With the user's id in the key, the entry belongs to the previous user: nothing shows it, and it's removed `gcTime` after the write. A save that only updates what's cached, `(todos) => todos?.map(…)`, finds nothing after the clear and writes nothing, and so does a [rollback](/mutations/optimistic-updates#approach-2-writing-to-the-cache) written as `(todos) => todos && previous`.

## What waiting code gets

A call that waits for a fetch you cancel or remove still settles:

- After **`cancelQueries`**, a `query()`, `infiniteQuery()` or `fetchQuery()` waiting for the fetch resolves with the data the cache holds or, if it holds none yet, rejects with a `CancelledError`.
- After **`removeQueries`** or **`clear`**, it rejects with a `CancelledError`, even if the query had data: the data is gone.
- After **`resetQueries`**, it gets the outcome of the new fetch, or rejects with a `CancelledError` if none starts right away.
- `refetch()` and `invalidateQueries()` resolve either way, unless `refetch()` is called with `throwOnError: true`: then it settles like a `query()` call.
- A mutation's `mutateAsync()` settles as the mutation does: `clear()` doesn't stop one in flight, and one that waits in its scope rejects with a `CancelledError`.

A `CancelledError` doesn't mean the request failed. Tell the two apart with `instanceof`:

```ts
import { CancelledError } from 'ngx-signal-query'

try {
  await this.#client.query(this.#queries.list())
} catch (error) {
  if (error instanceof CancelledError) return // e.g. signed out meanwhile

  throw error
}
```

## Which to reach for

|  | keeps data? | refetches? | use when |
| --- | --- | --- | --- |
| `invalidateQueries` | yes | yes (if observed) | data changed, refresh it |
| `refetchQueries` | yes | yes (if observed) | refresh what's on screen now |
| `cancelQueries` | yes | no | stop a fetch you don't want |
| `removeQueries` | no | no | some data should be gone (cleanup) |
| `resetQueries` | no | yes (if observed) | start over, with no old data on screen |
| `clear` | no | no | everything should be gone, mutations too (logout) |

## A note if you're coming from TanStack Query

- **A reset asks an `initialData` function again.** TanStack puts back what the function gave when the query was created, such as a row from the previous account's list.
- **After a reset, a dependent query waits for the one it depends on**, and the promise of `resetQueries` doesn't cover it. TanStack fetches both at once, the dependent one while the other's data is gone, and its promise covers both.
- **Cancelling a refetch that replaced a fetch in flight goes back to before both.** TanStack goes back to the state as the refetch started, which holds the failed attempts and the page direction of the fetch that it replaced. So when a refetch of a list fails, a next page is asked for, and a refetch replaces it, cancelling that refetch leaves `isFetchNextPageError()` `true` there, for the error that the refetch of the list left. Here the list reads as it did before the next page was asked for: `isRefetchError()` is `true`.
