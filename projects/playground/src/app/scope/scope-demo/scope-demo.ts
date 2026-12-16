import { ChangeDetectionStrategy, Component } from '@angular/core'

import { AutosaveCard } from '../autosave-card'
import { ASLEEP_LATENCY, AWAKE_LATENCY, STAYS_AWAKE } from '../autosave-server'

/**
 * Demo of issue #145. Without a scope, each save of a title is sent at once,
 * so the server may store an older one last, and the older title wins. With a
 * scope, each save waits for the one before, so the last title wins.
 */
@Component({
  selector: 'app-scope-demo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AutosaveCard],
  templateUrl: './scope-demo.html',
  styleUrl: './scope-demo.scss',
})
export class ScopeDemo {
  protected readonly asleepLatency = ASLEEP_LATENCY
  protected readonly awakeLatency = AWAKE_LATENCY
  protected readonly staysAwake = STAYS_AWAKE
}
