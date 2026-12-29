A single query's `isFetching()` tells you about that query. Sometimes you want the whole picture instead — "is _anything_ loading?" for a top-bar spinner, or "is _anything_ saving?" for a global "unsaved changes" guard. Two helpers give you exactly that, as signals, and a third lists the writes behind the count.

## `injectIsFetching`

Returns a **signal of how many queries are currently fetching** across the whole app:

```ts
export class AppComponent {
  protected readonly isFetching = injectIsFetching()
}
```

{% raw %}

```html
@if (isFetching()) {
  <div class="top-progress-bar"></div>
}
```

{% endraw %}

It's a count, not a boolean — `0` when idle, higher while requests are in flight — so `isFetching() > 0` (or just the truthiness of the number) is your "something is loading" check. Background refetches count too, so the bar shows up for a quiet stale-while-revalidate refresh, not only first loads.

### Scoping it with filters

Pass [filters](/query-client/filters) to count only part of the app — the same `queryKey` / `exact` matching as everywhere else:

```ts
// Only todo-related requests, including ['todos', 5], ['todos', { … }]
protected readonly todosLoading = injectIsFetching({ queryKey: ['todos'] })
```

So one page can show a spinner for _its_ data while the global bar tracks everything.

Pass a function instead when the filters read a signal or an input. It's read the way a query's options are, so the count follows them:

```ts
// The fetches of the todo this page shows
readonly id = input.required<number>()
protected readonly todoLoading = injectIsFetching(() => ({
  queryKey: ['todo', this.id()],
}))
```

## `injectIsMutating`

The write-side counterpart — a **signal of how many mutations are currently pending**:

```ts
export class AppComponent {
  protected readonly isSaving = injectIsMutating()
}
```

{% raw %}

```html
@if (isSaving()) {
  <span class="badge">Saving…</span>
}
```

{% endraw %}

Handy for a global "saving…" indicator, or to warn before navigating away while a write is still in flight.

A mutation counts until its hooks are done, so an async `onSuccess` in its options keeps the indicator on.

### Scoping it with a key

Give the mutations a [`mutationKey`](/mutations/mutation-options#naming-a-mutation-mutationkey), and pass a function that returns [filters](/query-client/filters#mutation-filters) to count only some of them. A todo's row can show "Saving…" for its own todo, wherever the write starts: in the row, a dialog or a service:

```ts
export class TodoRow {
  readonly todo = input.required<Todo>()

  protected readonly saving = injectIsMutating(() => ({
    mutationKey: ['todos', 'update', this.todo().id],
  }))
}
```

The function is read the way a query's options are, so it can read the input, and the count follows it. A write counts under the key it was started with. Only pending writes count, so the filters take no `status`. Outside an injection context, pass an injector after them: `injectIsMutating(() => filters, { injector })`.

## `injectMutationState`

The counters say how many writes are pending; `injectMutationState` says which. It's a **signal of the runs that match the filters**, whichever component or service started them, in the order they started. Each item is the run's state, or what `select` returns for it. Here a list marks the todos being deleted, from its own rows, a dialog or a service:

```ts
export class TodoList {
  protected readonly deletingIds = injectMutationState(() => ({
    filters: { mutationKey: ['todos', 'delete'], status: 'pending' },
    select: (mutation) => mutation.state.variables as number,
  }))
}
```

{% raw %}

```html
@for (todo of todos.data() ?? []; track todo.id) {
  <li [class.deleting]="deletingIds().includes(todo.id)">{{ todo.title }}</li>
}
```

{% endraw %}

`select` gets each run the way the [global callbacks](/query-client/global-callbacks) do: its `state`, `meta` and `mutationKey`. The filters can match any mutation, so its data, variables and context are `unknown` there, and its error is typed `Error`, unless you [declare another type](/queries/query-functions). Say what you expect with `as`, as above, or in the type of `select`'s parameter: `(mutation: MutationSnapshot<void, Error, number>) => mutation.state.variables` gives `number | undefined`. Nothing checks either against the mutations the filters match. Without `select`, each item is the run's state.

The filters take a `status`, unlike those of the counters, and a definition's key fits them, such as `this.#todos.remove().mutationKey`. They're a function, read the way a query's options are, so they can use an input, and the list follows it. Outside an injection context, pass an injector after them, as for `injectIsMutating`.

### What it lists

It lists what the mutation cache holds:

- **every pending write**, its hooks included, until `clear()` forgets it. A hook that returns `invalidateQueries()` keeps its write listed until the list is fresh, so a deleted row keeps its mark until it's gone;
- **the run that each `injectMutation()` still shows**, with its outcome: its latest run, until its next `mutate()` or `reset()`, a change of its key, or the destroy of the component or service where it ran.

A run that's done and that no mutation shows leaves the list at once: it isn't a history of writes. A write sent from a dialog that's closed at once stays listed while it's in flight, but not once it's failed. What has to outlive the component that started a write, such as a message about how it went, belongs in the mutation's own hooks, which run either way.

Like `data()`, the list stays the same array while the same runs are listed with equal items, and an item keeps its reference while it's equal and its run is still listed, even once a run before it leaves. So `includes()` finds the object a write was started with, and `@for` keeps the rows of the writes that stay.

## They're just signals

All three return plain signals, so they compose like any other signal — no subscriptions, no async pipe. Combine them, derive from them, read them in a `computed`:

```ts
// "The app is busy" — either reading or writing
protected readonly busy = computed(
  () => this.isFetching() > 0 || this.isSaving() > 0,
)
```
