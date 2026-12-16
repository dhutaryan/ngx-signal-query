Most of the time you can wait for a mutation to finish, then refetch. But for something that almost always succeeds — liking a post, adding a todo — waiting for the round trip feels sluggish. An **optimistic update** shows the result immediately, assuming success, and quietly reconciles (or rolls back) when the server answers.

There are two ways to do it, and they trade off simplicity against reach.

## Approach 1: from the mutation's `variables`

The simplest option touches nothing — no cache writes, no rollback. While the mutation is pending, you render its input directly, using `variables()` and `isPending()`:

```ts
export class TodosComponent {
  readonly #http = inject(HttpClient)
  readonly #client = injectQueryClient()
  readonly #queries = inject(TodoQueries)

  protected readonly todos = injectQuery(() => this.#queries.list())

  protected readonly addTodo = injectMutation(() => ({
    mutationFn: (title: string) =>
      this.#http.post<Todo>('/api/todos', { title }),
    // Pull the real list once the write settles, either way.
    onSettled: () => this.#client.invalidateQueries({ queryKey: ['todos'] }),
  }))
}
```

{% raw %}

```html
<ul>
  @for (todo of todos.data() ?? []; track todo.id) {
    <li>{{ todo.title }}</li>
  }

  <!-- The pending todo, shown optimistically. -->
  @if (addTodo.isPending()) {
    <li style="opacity: 0.5">{{ addTodo.variables() }}</li>
  }
</ul>

@if (addTodo.isError()) {
  <p class="error">
    Couldn't add “{{ addTodo.variables() }}”.
    <button (click)="addTodo.mutate(addTodo.variables()!)">Retry</button>
  </p>
}
```

{% endraw %}

The dimmed row appears the instant you submit, and when the refetch lands the real todo takes its place — no flicker, because the row was there the whole time. On error there's nothing to undo: the optimistic row simply isn't in the cache to begin with.

This is the approach to reach for first. It's less code and easier to reason about — **when the optimistic result only needs to show in one place.** Because it reads the mutation's own `variables()`, it's local to the component that owns the mutation, unless another component reads them as below.

### From another component

When the todo is added somewhere else, such as in a dialog, give the mutation a [`mutationKey`](/mutations/mutation-options#naming-a-mutation-mutationkey), and let the list read the titles being added with [`injectMutationState`](/query-client/global-indicators#injectmutationstate):

```ts
// In the dialog:
protected readonly addTodo = injectMutation(() => ({
  mutationKey: ['todos', 'add'],
  mutationFn: (title: string) =>
    this.#http.post<Todo>('/api/todos', { title }),
  // Returned, so the add stays pending until the list has the new todo.
  onSettled: () => this.#client.invalidateQueries({ queryKey: ['todos'] }),
}))

// In the list:
protected readonly adding = injectMutationState(() => ({
  filters: { mutationKey: ['todos', 'add'], status: 'pending' },
  select: (mutation) => mutation.state.variables as string,
}))
```

{% raw %}

```html
@for (title of adding(); track $index) {
  <li style="opacity: 0.5">{{ title }}</li>
}
```

{% endraw %}

An add shows in the list while it's in flight, also once the dialog is closed, and leaves it when it's done: the refetched list has the todo by then. If it fails, the dimmed row just goes away, so report the failure from the mutation's own `onError`, which runs even after the dialog is gone.

## Approach 2: writing to the cache

When the change needs to be reflected **everywhere** that reads the data — the list, a counter, a detail view — update the cache itself in `onMutate`, and keep a snapshot so you can roll back on failure.

```ts
protected readonly addTodo = injectMutation(() => ({
  mutationFn: (title: string) => this.#http.post<Todo>('/api/todos', { title }),

  onMutate: (title) => {
    // Stop any in-flight refetch from landing on top of our optimistic write.
    this.#client.cancelQueries({ queryKey: ['todos'] })

    // Snapshot for rollback…
    const previous = this.#client.getQueryData<Todo[]>(['todos'])

    // …then add the optimistic todo to the list, if it's loaded. A temporary
    // negative id keeps it distinct until the server assigns a real one.
    this.#client.setQueryData<Todo[]>(
      ['todos'],
      (todos) => todos && [...todos, { id: -Date.now(), title }],
    )

    return { previous }
  },

  onError: (_error, _title, context) => {
    // Put the snapshot back, if the list is cached.
    this.#client.setQueryData<Todo[]>(
      ['todos'],
      (todos) => todos && context?.previous,
    )
  },

  onSettled: () => {
    // Reconcile with the server — swaps the temp row for the real one.
    this.#client.invalidateQueries({ queryKey: ['todos'] })
  },
}))
```

Every query reading `['todos']` shows the new row at once, and any of them reverts if the write fails. The three hooks split the work cleanly:

- **`onMutate`** — cancel, snapshot, write. Its return value becomes the `context` the other hooks receive.
- **`onError`** — restore the snapshot from `context`.
- **`onSettled`** — invalidate, so the optimistic guess is replaced by real server data whether it succeeded or failed.

The write goes only into a list that's loaded. A default such as `(todos = [])` would give a key nothing has fetched a list of just the new row, which a component showing the key later takes as the whole list. See [Manual Cache Updates](/query-client/manual-cache-updates). The rollback goes only into a list that's still cached: once [`clear()`](/query-client/cancellation-and-removal#clear--empty-the-cache) has emptied the cache on logout, it doesn't bring the previous user's list back.

With the list's key from its `queryOptions()` definition, such as `this.#queries.list().queryKey`, there's no `<Todo[]>` to write, or to get wrong: `getQueryData` and `setQueryData` take the type from the key (see [Query Options](/queries/query-options#the-key-carries-the-data-type)).

### Why `cancelQueries` first

If a background refetch for `['todos']` is already in flight, it will resolve _after_ your optimistic write and overwrite it with the old list — the new row would flash in, then vanish until the mutation completes. `cancelQueries({ queryKey: ['todos'] })` stops that in-flight fetch so your optimistic data is the last word until `onSettled` refetches deliberately. It's synchronous here — no `await` needed.

### Updating a single item

The same shape works for editing one entry — snapshot it, overwrite it, restore on error:

```ts
onMutate: (updated) => {
  this.#client.cancelQueries({ queryKey: ['todos', 'detail', updated.id] })

  const previous = this.#client.getQueryData<Todo>([
    'todos',
    'detail',
    updated.id,
  ])

  // Only a todo that's cached: a failed save then leaves no unsaved edit
  // behind.
  this.#client.setQueryData<Todo>(
    ['todos', 'detail', updated.id],
    (todo) => todo && updated,
  )

  return { previous }
},

onError: (_error, updated, context) => {
  this.#client.setQueryData<Todo>(
    ['todos', 'detail', updated.id],
    (todo) => todo && context?.previous,
  )
},
```

### Every list a todo is in

With a list cached per filter, a todo sits in every list that holds it. `getQueriesData` snapshots them all, whatever their filters, and `setQueriesData` updates them:

```ts
protected readonly deleteTodo = injectMutation(() => ({
  mutationFn: (id: number) => this.#http.delete(`/api/todos/${id}`),

  onMutate: (id) => {
    this.#client.cancelQueries({ queryKey: ['todos', 'list'] })

    const previous = this.#client.getQueriesData<Todo[]>({
      queryKey: ['todos', 'list'],
    })

    this.#client.setQueriesData<Todo[]>(
      { queryKey: ['todos', 'list'] },
      (todos) => todos?.filter((todo) => todo.id !== id),
    )

    return { previous }
  },

  onError: (_error, _id, context) => {
    // The keys carry the type: no generic here.
    context?.previous.forEach(([key, todos]) =>
      this.#client.setQueryData(key, (cached) => cached && todos),
    )
  },

  onSettled: () => {
    this.#client.invalidateQueries({ queryKey: ['todos'] })
  },
}))
```

A list with no data yet is left alone both ways: `todos?.filter(…)` gives `undefined` for it, and so does its snapshot.

## Which to use

|             | `variables`                    | cache                      |
| ----------- | ------------------------------ | -------------------------- |
| code        | minimal                        | more                       |
| rollback    | none needed                    | manual snapshot            |
| shows up in | where you render the variables | everywhere the key is read |

Start with **`variables`**. Move to the **cache** approach only when everything that reads the data has to show the change, such as a counter and a detail view as well as the list, or when the rollback needs to be exact.

> **Note for TanStack Query users.** `injectMutationState` lists what the mutation cache holds: the writes in flight and the outcome that each mutation still shows. A write that's done isn't kept for a `gcTime` after that, so the list has no history of the writes that went through.
