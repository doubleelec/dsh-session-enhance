import { describe, expect, it } from 'vitest'
import { indexOfModelOption, loadDebateModelPrefs, saveDebateModelPrefs } from '../../src/client/modelPrefs'

describe('debate model preferences', () => {
  it('is empty without window (node env)', () => {
    expect(loadDebateModelPrefs()).toEqual({})
    expect(() => saveDebateModelPrefs({ builder: { provider: 'p', model: 'm' } })).not.toThrow()
  })

  it('resolves saved provider/model to current option index, falling back when removed', () => {
    const opts = [
      { provider: 'local-proxy', model: 'free-auto' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
    ]
    expect(indexOfModelOption(opts, { provider: 'deepseek-account', model: 'deepseek-flash' }, 0)).toBe(1)
    expect(indexOfModelOption(opts, undefined, 0)).toBe(0)
    expect(indexOfModelOption(opts, { provider: 'gone', model: 'old' }, 0)).toBe(0)
  })
})
