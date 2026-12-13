`placeholderData` lets a query show _something_ while it loads its first data — a preview, a stand-in, the previous page — instead of a spinner. Unlike [Initial Data](/queries/initial-data), it is **never written to the cache**: the query stays `'pending'` underneath, and the placeholder vanishes the moment real data arrives.

## The basics

```ts
protected readonly todos = injectQuery(() => ({
  queryKey: ['todos'],
  queryFn: () => this.#http.get<Todo[]>('/api/todos'),
  placeholderData: [{ id: 1, title: 'Buy milk' }],
}))
```

While the request is in flight, `data()` returns the placeholder and `status()` reads `'success'` — so your template renders content, not a loading state. When the fetch resolves, the placeholder is replaced by the real data.

It shows again while a query that failed before it had any data is tried again: the query is back in `'pending'` for the new attempt.

The cache never sees any of it. Another component reading `['todos']` gets `undefined` until the real fetch lands — the placeholder is local to this one query result.

The placeholder has the query's data type, here `Todo[]`, or for an [infinite query](/queries/infinite-queries) its pages. One that's missing fields is a type error, as code reading `data()` would find them missing. One TypeScript quirk: an inline object whose field has a literal type, like `status: 'open' | 'done'`, is an error even when it fits, because TypeScript widens `'open'` to `string` before it knows the data type. Add `satisfies` with the type, or keep the placeholder in a typed constant:

```ts
placeholderData: { id: 1, status: 'open' } satisfies Ticket,
```

## Telling placeholder from real data

Because `status()` is `'success'`, you need another way to know the data is only a stand-in. That's `isPlaceholderData()`:

{% raw %}

```ts
@Component({
  template: `
    @if (todos.data(); as list) {
      <ul [class.stale]="todos.isPlaceholderData()">
        @for (todo of list; track todo.id) {
          <li>{{ todo.title }}</li>
        }
      </ul>
    }
  `,
})
```

{% endraw %}

It's `true` while the placeholder is on screen and flips to `false` when the real data replaces it. Use it to dim the UI, show a subtle spinner, or disable actions that shouldn't run against fake data.

> `isFetching()` stays `true` the whole time the real request is running — the placeholder only masks the _loading_ state (`isLoading()` is `false`), not the fact that a fetch is happening. `isRefetching()` is `true` meanwhile: the placeholder counts as data on screen, so the load reads as a background refetch.

## A value or a function

Pass a function to compute the placeholder from the **previous** query's data. This is what makes paginated and filtered lists stop flickering: when the key changes, the function receives the data that was on screen a moment ago.

```ts
protected readonly page = signal(1)

protected readonly todos = injectQuery(() => ({
  queryKey: ['todos', this.page()],
  queryFn: () => this.#http.get<Todo[]>(`/api/todos?page=${this.page()}`),
  placeholderData: (previousData) => previousData,
}))
```

Now clicking to page 2 keeps page 1's rows visible (with `isPlaceholderData() === true`) instead of collapsing to a spinner, until page 2 arrives.

## keepPreviousData

`(previousData) => previousData` is common enough that there's a helper for it:

```ts
import { injectQuery, keepPreviousData } from 'ngx-signal-query'

protected readonly todos = injectQuery(() => ({
  queryKey: ['todos', this.page()],
  queryFn: () => this.#http.get<Todo[]>(`/api/todos?page=${this.page()}`),
  placeholderData: keepPreviousData,
}))
```

`keepPreviousData` _is_ `(previousData) => previousData` — nothing more. Reach for it whenever the last successful result is a good-enough stand-in for the next one.

The "previous data" is the last result that actually had data. If a key change lands on a query that never resolves and you move on again, the placeholder still falls back to the last real data you saw — not to `undefined`.

## The previous query

The function also gets the query that the previous data comes from, as the component left it: its key, its state and its `meta`. Use it to keep the data only when it fits the new key. In a list with a filter and pages, the previous page stands in well for the next page of the same filter, but rows of another filter don't, and `keepPreviousData` keeps both:

```ts
readonly status = input.required<'open' | 'done'>()

protected readonly page = signal(1)

protected readonly todos = injectQuery(() => ({
  queryKey: ['todos', this.status(), this.page()],
  queryFn: () =>
    this.#http.get<Todo[]>('/api/todos', {
      params: { status: this.status(), page: this.page() },
    }),
  placeholderData: (previousData, previousQuery) =>
    previousQuery?.queryKey[1] === this.status() ? previousData : undefined,
}))
```

A page change keeps the rows on screen as a placeholder, and a status change shows the loading state until the rows of the new status arrive. Both arguments are `undefined` while there's no previous data, such as on the first load.

## Seeding from another query

Like `initialData`, the placeholder can come from data you already have in the cache — a list row standing in for a detail view. The difference is that here it stays a stand-in and never pollutes the detail cache entry:

```ts
export class TodoDetailComponent {
  readonly #http = inject(HttpClient)
  readonly #client = injectQueryClient()

  readonly todoId = input.required<number>()

  protected readonly todo = injectQuery(() => ({
    queryKey: ['todos', 'detail', this.todoId()],
    queryFn: () => this.#http.get<Todo>(`/api/todos/${this.todoId()}`),
    placeholderData: () =>
      this.#client
        .getQueryData<Todo[]>(['todos', 'list'])
        ?.find((todo) => todo.id === this.todoId()),
  }))
}
```

The detail view renders instantly from the list row, then the real fetch replaces it. The list here holds whole todos, so a row has the detail's type. If your list rows have fewer fields than the detail, fill in the rest when you build the placeholder. If the list isn't in the cache, the function returns `undefined` and the query starts `'pending'` as usual.

## placeholderData or initialData?

They look similar — both render something before the fetch finishes — but they sit on opposite sides of the cache:

|  | `placeholderData` | `initialData` |
| --- | --- | --- |
| Written to the cache? | No | Yes |
| `status()` while shown | `'success'` | `'success'` |
| `isPlaceholderData()` | `true` | `false` |
| `dataUpdatedAt()` | `0` | `initialDataUpdatedAt`, or when it was seeded |
| Counts as a fetch for `isFetched()`? | No | No |
| `undefined` in the type of `data()`? | Yes | No, with a seed that's always there |
| Other observers see it? | No | Yes |
| Good for | temporary stand-ins, previous page | real data you'd keep |

The rule of thumb from the [Initial Data](/queries/initial-data) guide still holds:

- Data you'd be happy to keep and share across the app? `initialData`.
- Data that's just a stand-in until the real thing loads? `placeholderData`.

If the two are set together, `initialData` wins whenever it seeds the cache: the query has real data, so the placeholder is never consulted. An `initialData` function that returns `undefined` seeds nothing, and the placeholder shows while the query loads.
