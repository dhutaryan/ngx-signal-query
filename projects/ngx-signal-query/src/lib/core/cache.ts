import { DestroyRef, inject, signal, untracked } from '@angular/core'
import { Subject } from 'rxjs'

/** @internal */
export abstract class Cache<TEntry, TEvent> {
  readonly #entries = signal<TEntry[]>([])

  // Reactive snapshot of all entries; updated on add/remove/clear so that
  // findAll() (and its computed consumers like isFetching) react to the
  // collection. Protected: only subclasses read it, never external code.
  protected readonly entries = this.#entries.asReadonly()

  readonly #entriesMap = new Map<string, TEntry>()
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
    return Array.from(this.#entriesMap.values())
  }

  clear(): void {
    this.#entriesMap.clear()
    this.#sync()
  }

  // Updates the snapshot again once the current computation is over, in a
  // microtask. An entry added in the middle of a computation is in the
  // snapshot at once, but a computed that read the snapshot earlier in that
  // computation doesn't hear of it: it only starts listening once its
  // computation is done. The second update reaches it.
  notifyLater(): void {
    queueMicrotask(() => this.#sync())
  }

  /**
   * Tells the subscribers of `events` of a change, at once, outside any
   * reactive context: what they read doesn't become a dependency of the
   * effect or the computed that the change was made from.
   */
  emit(event: TEvent): void {
    untracked(() => this.#events.next(event))
  }

  protected addEntry(key: string, entry: TEntry): TEntry {
    this.#entriesMap.set(key, entry)
    this.#sync()

    return entry
  }

  protected getEntry(key: string): TEntry | undefined {
    return this.#entriesMap.get(key)
  }

  protected removeEntry(key: string): boolean {
    const removed = this.#entriesMap.delete(key)

    if (removed) this.#sync()

    return removed
  }

  #sync(): void {
    this.#entries.set(Array.from(this.#entriesMap.values()))
  }
}
