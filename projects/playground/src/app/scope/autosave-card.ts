import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  booleanAttribute,
  computed,
  inject,
  input,
  signal,
} from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { injectMutation } from 'ngx-signal-query'
import { take, timer } from 'rxjs'

import { AutosaveServer, FIRST_TITLE } from './autosave-server'

/** The titles that the “Type it” button types, one after the other. */
const TYPED = ['Buy', 'Buy milk']

/** The pause between them, in ms. */
const TYPING_PAUSE = 200

/**
 * A title that saves itself as it's typed: each change is one save. It shows
 * the title in the field next to the one the server ends up with. With
 * `scoped`, each save waits for the one before.
 */
@Component({
  selector: 'app-autosave-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [AutosaveServer],
  template: `
    <h3>{{ scoped() ? 'With a scope' : 'Without a scope' }}</h3>

    <pre>{{ code() }}</pre>

    <div class="controls">
      <input
        #field
        aria-label="Title"
        [value]="title()"
        (input)="type(field.value)"
      />
      <button class="primary" (click)="typeIt()" [disabled]="busy()">
        Type it: “Buy”, then “Buy milk”
      </button>
      <button (click)="startOver()" [disabled]="busy()">Start over</button>
    </div>

    <table class="titles">
      <tbody>
        <tr>
          <th>in the field</th>
          <td>{{ title() }}</td>
        </tr>
        <tr>
          <th><code>save.data()</code></th>
          <td>{{ save.data() ?? '–' }}</td>
        </tr>
        <tr>
          <th><code>save.isPaused()</code></th>
          <td>{{ save.isPaused() }}</td>
        </tr>
        <tr>
          <th>on the server</th>
          <td [class.bad]="wrong()">
            {{ server.title() }}
            @if (server.inFlight(); as count) {
              <span class="state">({{ count }} in flight)</span>
            } @else if (wrong()) {
              — the older title won
            }
          </td>
        </tr>
      </tbody>
    </table>

    <ol class="timeline">
      @for (entry of server.entries(); track $index) {
        <li [class]="entry.kind">
          <span class="at">+{{ (entry.at / 1000).toFixed(1) }} s</span>
          {{ entry.text }}
        </li>
      }
    </ol>
  `,
  styles: `
    :host {
      display: block;
      border: 1px solid #d0d7de;
      border-radius: 6px;
      padding: 0.75rem;
    }

    h3 {
      margin: 0 0 0.5rem;
      font-size: 0.9rem;
    }

    pre {
      margin: 0 0 0.75rem;
      padding: 0.5rem;
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      background: #f6f8fa;
      border-radius: 4px;
      font-size: 0.8rem;
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.4rem;
      margin-bottom: 0.75rem;
    }

    input,
    button {
      padding: 0.3rem 0.6rem;
      border: 1px solid #d0d7de;
      border-radius: 6px;
      font: inherit;
      font-size: 0.85rem;
    }

    button {
      background: #f6f8fa;
      cursor: pointer;

      &.primary {
        background: #0969da;
        border-color: #0969da;
        color: #fff;
      }

      &:disabled {
        cursor: default;
        opacity: 0.5;
      }
    }

    .titles {
      border-collapse: collapse;
      font-size: 0.85rem;

      th,
      td {
        padding: 0.2rem 0.75rem 0.2rem 0;
        border-bottom: 1px solid #f0f2f4;
        text-align: left;
      }

      th {
        color: #57606a;
        font-weight: normal;
      }

      td {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }

      .bad {
        color: #cf222e;
        font-weight: 600;
      }
    }

    .state {
      color: #57606a;
    }

    .timeline {
      list-style: none;
      margin: 0.75rem 0 0;
      padding: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.8rem;

      .at {
        display: inline-block;
        min-width: 4rem;
        color: #57606a;
      }

      .stored {
        font-weight: 600;
      }

      .older {
        color: #cf222e;
        font-weight: 600;
      }
    }
  `,
})
export class AutosaveCard {
  readonly scoped = input(false, { transform: booleanAttribute })

  readonly #destroyRef = inject(DestroyRef)

  protected readonly server = inject(AutosaveServer)

  /** The title in the field. */
  protected readonly title = signal(FIRST_TITLE)

  protected readonly save = injectMutation(() => ({
    mutationFn: (title: string) => this.server.save(title),
    scope: this.scoped() ? { id: 'todo-1' } : undefined,
  }))

  /** The mutation, as an app would write it. */
  protected readonly code = computed(() =>
    [
      'save = injectMutation(() => ({',
      '  mutationFn: (title: string) =>',
      "    this.http.patch('/api/todos/1', { title }),",
      ...(this.scoped() ? ["  scope: { id: 'todo-1' },"] : []),
      '}))',
    ].join('\n'),
  )

  /** Whether a save is in flight or waits for its turn. */
  protected readonly busy = computed(
    () => this.server.inFlight() > 0 || this.save.isPending(),
  )

  /**
   * Whether every save has landed and the server has another title than the
   * field.
   */
  protected readonly wrong = computed(
    () => !this.busy() && this.server.title() !== this.title(),
  )

  protected type(title: string): void {
    this.title.set(title)
    this.save.mutate(title)
  }

  protected typeIt(): void {
    this.startOver()

    timer(0, TYPING_PAUSE)
      .pipe(take(TYPED.length), takeUntilDestroyed(this.#destroyRef))
      .subscribe((i) => this.type(TYPED[i]))
  }

  protected startOver(): void {
    this.server.startOver()
    this.save.reset()
    this.title.set(FIRST_TITLE)
  }
}
