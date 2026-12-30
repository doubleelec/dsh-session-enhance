import { describe, expect, it } from 'vitest'
import { clearStaleWriteClaim } from '../../src/index'

describe('clearStaleWriteClaim', () => {
  it('clears an orphaned in-process claim with no live handle', () => {
    const writers = new Map<string, unknown>([['s1', null]])
    const ctx = {
      get(name: string) {
        return name === 'sessionPersistence' ? { tracker: { writers, releaseClaim: (id: string) => writers.delete(id) } } : undefined
      },
    }
    expect(clearStaleWriteClaim(ctx, 's1')).toBe(true)
    expect(writers.has('s1')).toBe(false)
  })

  it('never touches an active writer handle or an unknown id', () => {
    const handle = { close() {} }
    const writers = new Map<string, unknown>([['s2', handle]])
    const ctx = {
      get(name: string) {
        return name === 'sessionPersistence' ? { tracker: { writers, releaseClaim: (id: string) => writers.delete(id) } } : undefined
      },
    }
    expect(clearStaleWriteClaim(ctx, 's2')).toBe(false)
    expect(clearStaleWriteClaim(ctx, 'missing')).toBe(false)
    expect(writers.get('s2')).toBe(handle)
  })
})
