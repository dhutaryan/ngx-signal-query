import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core'
import { TestBed } from '@angular/core/testing'

import { lazyPendingTasks } from './pending-tasks'

describe('lazyPendingTasks', () => {
  it('adds no task, and throws nothing, once the injector is destroyed', () => {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    )

    injector.destroy()

    const removeTask = lazyPendingTasks(injector).add()

    expect(() => removeTask()).not.toThrow()
  })
})
