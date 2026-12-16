import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core'

import { Log } from './core/log/log'
import { EffectsDemo } from './effects/effects-demo/effects-demo'
import { FirstLoadDemo } from './first-load/first-load-demo/first-load-demo'
import { FocusDemo } from './focus/focus-demo/focus-demo'
import { InfiniteDemo } from './infinite/infinite-demo/infinite-demo'
import { InvalidationDemo } from './invalidation/invalidation-demo/invalidation-demo'
import { LazyOptionsDemo } from './lazy-options/lazy-options-demo/lazy-options-demo'
import { MutationDemo } from './mutations/mutation-demo/mutation-demo'
import { PollingDemo } from './polling/polling-demo/polling-demo'
import { PromisesDemo } from './promises/promises-demo/promises-demo'
import { QueriesDemo } from './queries/queries-demo/queries-demo'
import { RemovalDemo } from './removal/removal-demo/removal-demo'
import { ScopeDemo } from './scope/scope-demo/scope-demo'
import { TodosApi } from './mutations/todos-api'

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MutationDemo,
    ScopeDemo,
    QueriesDemo,
    LazyOptionsDemo,
    InvalidationDemo,
    FirstLoadDemo,
    InfiniteDemo,
    PollingDemo,
    EffectsDemo,
    RemovalDemo,
    FocusDemo,
    PromisesDemo,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly api = inject(TodosApi)
  protected readonly log = inject(Log)

  /** Unmounting the demo is how we test what happens to in-flight mutations. */
  protected readonly mounted = signal(true)

  protected toggleBackend(): void {
    this.api.backend.update((backend) => (backend === 'real' ? 'fake' : 'real'))
    this.log.add(`backend → ${this.api.backend()}`, 'ui')
  }

  protected toggleFail(): void {
    this.api.shouldFail.update((fail) => !fail)
    this.log.add(`shouldFail → ${this.api.shouldFail()}`, 'ui')
  }

  protected toggleMount(): void {
    this.mounted.update((mounted) => !mounted)
    this.log.add(this.mounted() ? 'demo mounted' : 'demo DESTROYED', 'ui')
  }
}
