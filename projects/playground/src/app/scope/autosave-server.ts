import { Injectable, inject, signal } from '@angular/core'
import { type Observable, map, timer } from 'rxjs'

import { Log } from '../core/log/log'

/** The title that the server has at first. */
export const FIRST_TITLE = 'Milk'

/** How long a save takes when it wakes the server up, in ms. */
export const ASLEEP_LATENCY = 2000

/** How long a save takes while the server is awake, in ms. */
export const AWAKE_LATENCY = 300

/** How long the server stays awake after a save comes in, in ms. */
export const STAYS_AWAKE = 3000

/**
 * What a line of the timeline is about: a save sent (`sent`), one that the
 * server stored (`stored`), or one that it stored over a newer title
 * (`older`).
 */
export type TimelineKind = 'sent' | 'stored' | 'older'

export type TimelineEntry = {
  /** Ms since the first save of the timeline. */
  at: number
  text: string
  kind: TimelineKind
}

/**
 * The demo's fake server, which keeps one title, and the timeline of the
 * saves since the last Start over. A save that comes in after a pause wakes
 * the server up and takes longer than those that follow it. There's no
 * network.
 */
@Injectable()
export class AutosaveServer {
  /** The title that the server has. */
  readonly title = signal(FIRST_TITLE)

  /** Saves sent and not stored yet. */
  readonly inFlight = signal(0)

  /** The timeline since the last Start over, oldest first. */
  readonly entries = signal<readonly TimelineEntry[]>([])

  readonly #log = inject(Log)

  // Saves sent since the last Start over, to number them.
  #sent = 0
  // The number of the newest save stored since then.
  #newest = 0
  #startedAt = 0
  #lastSentAt = -Infinity

  /** Puts the first title back, and the server to sleep. */
  public startOver(): void {
    this.title.set(FIRST_TITLE)
    this.entries.set([])
    this.#sent = 0
    this.#newest = 0
    this.#lastSentAt = -Infinity
  }

  /**
   * One save: the server stores the title once it has handled the request.
   * The mutation calls mutationFn once per save.
   */
  public save(title: string): Observable<string> {
    const n = ++this.#sent
    const now = performance.now()
    const asleep = now - this.#lastSentAt > STAYS_AWAKE

    if (n === 1) this.#startedAt = now

    this.#lastSentAt = now
    this.inFlight.update((count) => count + 1)
    this.#note(`PATCH “${title}” sent`, 'sent')
    this.#log.add(`scope demo · PATCH “${title}”`, 'query')

    return timer(asleep ? ASLEEP_LATENCY : AWAKE_LATENCY).pipe(
      map(() => {
        this.#store(n, title)

        return title
      }),
    )
  }

  #store(n: number, title: string): void {
    const older = n < this.#newest
    const before = this.title()

    this.#newest = Math.max(n, this.#newest)
    this.title.set(title)
    this.inFlight.update((count) => count - 1)

    if (older) {
      this.#note(`server stored “${title}” over the newer “${before}”`, 'older')
    } else {
      this.#note(`server stored “${title}”`, 'stored')
    }
  }

  #note(text: string, kind: TimelineKind): void {
    const at = Math.round(performance.now() - this.#startedAt)

    this.entries.update((entries) => [...entries, { at, text, kind }])
  }
}
