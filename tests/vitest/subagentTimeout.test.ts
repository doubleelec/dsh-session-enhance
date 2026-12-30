import { describe, expect, it } from 'vitest'
import { askSubagent } from '../../src/host/cage'

describe('askSubagent activation timeout', () => {
  it('does not hang forever when startActivation ignores its abort signal', async () => {
    let disposed = false
    const subagents: any = {
      startActivation: () => new Promise(() => {}), // 永不 settle,且不理 signal
    }
    void disposed
    await expect(
      askSubagent(subagents, { session: { id: 's1' } } as any, 's1', 'synthesizer', '写地图', { provider: 'p', model: 'm' }, new AbortController().signal, 60),
    ).rejects.toThrow('subagent-synthesizer:timeout(0.001min,写超时,已中止,route=p/m)')
  })
})
