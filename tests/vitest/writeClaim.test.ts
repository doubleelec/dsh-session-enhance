import { describe, expect, it } from 'vitest'
import { clearStaleWriteClaim, resolveStartQuestion } from '../../src/index'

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

describe('resolveStartQuestion', () => {
  it('falls back to the panel hint when history is unavailable for a continuation phrase', () => {
    expect(resolveStartQuestion([], '再辩一轮').question).toBe('再辩一轮')
    expect(resolveStartQuestion([], '请再次就这个问题辩论吧。').question).toBe('请再次就这个问题辩论吧。')
  })

  it('still prefers the concrete question from history when it is readable', () => {
    const events = [{ type: 'user/message', data: { content: '这两个 ETF 哪个更适合做电力基建？' } }]
    expect(resolveStartQuestion(events, '再辩一轮').question).toBe('这两个 ETF 哪个更适合做电力基建？')
    expect(resolveStartQuestion(events, '主库延迟高怎么办').question).toBe('主库延迟高怎么办')
  })
})
