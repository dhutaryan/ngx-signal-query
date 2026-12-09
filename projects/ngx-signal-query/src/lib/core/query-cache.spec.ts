import { computed } from '@angular/core'
import { TestBed } from '@angular/core/testing'

import { QueryCache } from './query-cache'

// How long the queries here stay once unused: gc plays no part in these specs.
const gcTime = Infinity

describe('QueryCache', () => {
  let cache: QueryCache

  beforeEach(() => {
    // It injects the app's pending tasks for its queries.
    cache = TestBed.runInInjectionContext(() => new QueryCache())
  })

  describe('getOrCreate', () => {
    it('creates a query and caches it by key', () => {
      const query = cache.getOrCreate(['todos'], gcTime)

      expect(query.key).toEqual(['todos'])
      expect(cache.get(['todos'])).toBe(query)
    })

    it('returns the same instance for an equal key (order-independent hash)', () => {
      const a = cache.getOrCreate(['k', { a: 1, b: 2 }], gcTime)
      const b = cache.getOrCreate(['k', { b: 2, a: 1 }], gcTime)

      expect(a).toBe(b)
      expect(cache.getAll().length).toBe(1)
    })

    it('creates distinct queries for distinct keys', () => {
      const a = cache.getOrCreate(['a'], gcTime)
      const b = cache.getOrCreate(['b'], gcTime)

      expect(a).not.toBe(b)
      expect(cache.getAll().length).toBe(2)
    })
  })

  describe('get', () => {
    it('returns undefined for an unknown key', () => {
      expect(cache.get(['nope'])).toBeUndefined()
    })
  })

  describe('find', () => {
    it("updates a computed as the key's entry is added and removed", () => {
      const found = computed(() => cache.find(['x']))

      expect(found()).toBeUndefined()

      const query = cache.getOrCreate(['x'], gcTime)

      expect(found()).toBe(query)

      cache.remove(query)

      expect(found()).toBeUndefined()
    })

    it("updates a computed as the key's entry is removed, then a new one is added and removed", () => {
      const first = cache.getOrCreate(['x'], gcTime)
      const found = computed(() => cache.find(['x']))

      expect(found()).toBe(first)

      cache.remove(first)

      expect(found()).toBeUndefined()

      const second = cache.getOrCreate(['x'], gcTime)

      expect(found()).toBe(second)

      cache.remove(second)

      expect(found()).toBeUndefined()
    })

    it("updates a computed as clear() drops the key's entry", () => {
      const query = cache.getOrCreate(['x'], gcTime)
      const found = computed(() => cache.find(['x']))

      expect(found()).toBe(query)

      cache.clear()

      expect(found()).toBeUndefined()
    })

    // An extra run finds the same entry, so only the count shows it.
    it("doesn't re-run a computed as another key's entry is added and removed", () => {
      const query = cache.getOrCreate(['x'], gcTime)
      let runs = 0
      const found = computed(() => {
        runs++

        return cache.find(['x'])
      })

      expect(found()).toBe(query)

      const other = cache.getOrCreate(['y'], gcTime)

      expect(found()).toBe(query)

      cache.remove(other)

      expect(found()).toBe(query)
      expect(runs).toBe(1)
    })
  })

  describe('findAll', () => {
    beforeEach(() => {
      cache.getOrCreate(['todos'], gcTime)
      cache.getOrCreate(['todos', 1], gcTime)
      cache.getOrCreate(['users'], gcTime)
    })

    it('returns every query when no filter is given', () => {
      expect(cache.findAll().length).toBe(3)
    })

    it('partial-matches by key prefix', () => {
      const found = cache.findAll({ queryKey: ['todos'] })

      expect(found.map((q) => q.key)).toEqual([['todos'], ['todos', 1]])
    })

    it('updates a computed as a query is added and removed', () => {
      const keys = computed(() => cache.findAll().map((query) => query.key))

      expect(keys()).toEqual([['todos'], ['todos', 1], ['users']])

      const query = cache.getOrCreate(['posts'], gcTime)

      expect(keys()).toEqual([['todos'], ['todos', 1], ['users'], ['posts']])

      cache.remove(query)

      expect(keys()).toEqual([['todos'], ['todos', 1], ['users']])
    })

    it('matches only the exact key with exact: true', () => {
      const found = cache.findAll({ queryKey: ['todos'], exact: true })

      expect(found.map((q) => q.key)).toEqual([['todos']])
    })
  })

  describe('remove', () => {
    it('destroys the query it removes', () => {
      const query = cache.getOrCreate(['x'], gcTime)

      spyOn(query, 'destroy')
      cache.remove(query)

      expect(query.destroy).toHaveBeenCalled()
    })

    it('drops the query from the cache', () => {
      const query = cache.getOrCreate(['x'], gcTime)

      cache.remove(query)

      expect(cache.get(['x'])).toBeUndefined()
      expect(cache.getAll()).toEqual([])
    })

    it('only removes the instance currently stored under the key', () => {
      const stale = cache.getOrCreate(['x'], gcTime)

      cache.remove(stale)

      // A fresh query is created under the same key.
      const current = cache.getOrCreate(['x'], gcTime)

      expect(current).not.toBe(stale)

      // Removing the stale instance must not evict the current one.
      cache.remove(stale)

      expect(cache.get(['x'])).toBe(current)
    })

    it('is a no-op for a query that is not cached', () => {
      const tracked = cache.getOrCreate(['kept'], gcTime)
      const orphan = cache.getOrCreate(['orphan'], gcTime)

      cache.remove(orphan)

      expect(() => cache.remove(orphan)).not.toThrow()
      expect(cache.get(['kept'])).toBe(tracked)
    })
  })

  describe('clear', () => {
    it('destroys every query and empties the cache', () => {
      const a = cache.getOrCreate(['a'], gcTime)
      const b = cache.getOrCreate(['b'], gcTime)

      spyOn(a, 'destroy')
      spyOn(b, 'destroy')

      cache.clear()

      expect(a.destroy).toHaveBeenCalled()
      expect(b.destroy).toHaveBeenCalled()
      expect(cache.getAll()).toEqual([])
    })
  })
})
