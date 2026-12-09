import {
  DestroyRef,
  type WritableSignal,
  inject,
  signal,
  untracked,
} from '@angular/core'
import { Subject } from 'rxjs'

// An entry, and the signal that tells whoever found it through findEntry()
// that it has left the cache. It turns true once, on removal: a key that
// comes back gets a new slot.
type Slot<TEntry> = { entry: TEntry; removed: WritableSignal<boolean> }

/** @internal */
export abstract class Cache<TEntry, TEvent> {
  readonly #slots = new Map<string, Slot<TEntry>>()

  // Changes when an entry is added or removed, and on notifyLater(): only the
  // change matters, not the number. entries() depends on it, and so does
  // findEntry() for a key with no entry.
  readonly #version = signal(0)

  // The list that entries() gives, built on the first read after a change and
  // dropped on the next change, so that it doesn't keep a removed entry.
  #list: TEntry[] | null = null

  readonly #events = new Subject<TEvent>()

  // What emit() reports, for the client to hand out: an Observable, which
  // has no next(). It must follow `#events`, which it reads during
  // initialization (field init order).
  // eslint-disable-next-line @typescript-eslint/member-ordering
  readonly events = this.#events.asObservable()

  constructor() {
    // The events end with the injector that provides the cache.
    inject(DestroyRef).onDestroy(() => this.#events.complete())
  }

  getAll(): TEntry[] {
    const all: TEntry[] = []

    // A loop: Array.from() with a map function is several times slower.
    for (const slot of this.#slots.values()) all.push(slot.entry)

    return all
  }

  clear(): void {
    this.#slots.forEach((slot) => slot.removed.set(true))
    this.#slots.clear()
    this.#notify()
  }

  // Tells the readers of entries() again once the current computation is
  // over, in a microtask. An entry added in the middle of a computation is
  // in entries() at once, but a computed that read entries() earlier in that
  // computation doesn't hear of it: it only starts listening once its
  // computation is done. The second notice reaches it.
  notifyLater(): void {
    queueMicrotask(() => this.#notify())
  }

  /**
   * Tells the subscribers of `events` of a change, at once, outside any
   * reactive context: what they read doesn't become a dependency of the
   * effect or the computed that the change was made from.
   */
  emit(event: TEvent): void {
    untracked(() => this.#events.next(event))
  }

  // All entries, read reactively: a computed that calls findAll(), such as the
  // one injectIsFetching() returns, re-runs when an entry is added or removed.
  // Protected: only subclasses read it, never external code.
  protected entries(): TEntry[] {
    this.#version()

    return (this.#list ??= this.getAll())
  }

  protected addEntry(key: string, entry: TEntry): TEntry {
    this.#slots.set(key, { entry, removed: signal(false) })
    this.#notify()

    return entry
  }

  protected getEntry(key: string): TEntry | undefined {
    return this.#slots.get(key)?.entry
  }

  // Like getEntry(), but reactive: a computed or an effect that calls it
  // re-runs once the entry it got leaves the cache or, if it got none, when
  // any entry is added or removed. So with N queries on screen, each with an
  // entry for its key, an entry added or removed re-runs only the readers of
  // its key, not all N. It reads `removed` only to subscribe: while the slot
  // is in the cache, it's false.
  protected findEntry(key: string): TEntry | undefined {
    const slot = this.#slots.get(key)

    if (!slot) {
      this.#version()

      return undefined
    }

    slot.removed()

    return slot.entry
  }

  protected removeEntry(key: string): boolean {
    const slot = this.#slots.get(key)

    if (!slot) return false

    this.#slots.delete(key)
    slot.removed.set(true)
    this.#notify()

    return true
  }

  #notify(): void {
    this.#list = null
    this.#version.update((version) => version + 1)
  }
}
