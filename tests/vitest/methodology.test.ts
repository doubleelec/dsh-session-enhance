import { describe, expect, it } from 'vitest'
import { MUNGER_BASELINE_BLOCK, MUNGER_CHALLENGE_BLOCK, MUNGER_SYNTH_BLOCK } from '../../src/debate/methodology'
import { buildBuilderPrompt, buildBuilderRoundPrompt, buildChallengerPrompt, buildSynthesizerPrompt } from '../../src/debate/debate'

describe('domain-agnostic decision baseline', () => {
  it('states all five notions with explicit deliverables and no domain-specific metrics', () => {
    for (const marker of ['① 大问题与硬约束', '② 同口径量化', '③ 逆向失败模式', '④ 多学科交叉', '⑤ 多因素共振']) {
      expect(MUNGER_BASELINE_BLOCK).toContain(marker)
    }
    expect(MUNGER_BASELINE_BLOCK).toContain('不同口径不许混比')
    expect(MUNGER_BASELINE_BLOCK).toContain('翻转条件')
    for (const jargon of ['ETF', '基金', '管理费', '最大回撤', '夏普']) {
      expect(MUNGER_BASELINE_BLOCK).not.toContain(jargon)
    }
  })

  it('is wired into builder, round, challenger and synthesizer prompts', () => {
    const lenses = [{ id: 'cost', name: '成本', description: 'd' }]
    expect(buildBuilderPrompt('要不要上 K8s?', lenses, 'selection')).toContain(MUNGER_BASELINE_BLOCK)
    expect(buildBuilderRoundPrompt('要不要上 K8s?', 'x', 1, 3)).toContain(MUNGER_BASELINE_BLOCK)
    const challenger = buildChallengerPrompt('要不要上 K8s?', 'x', '', 1, 3)
    expect(challenger).toContain(MUNGER_CHALLENGE_BLOCK)
    expect(buildSynthesizerPrompt('要不要上 K8s?', 'x', 'selection')).toContain(MUNGER_SYNTH_BLOCK)
  })
})
