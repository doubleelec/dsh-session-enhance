import { describe, expect, it } from 'vitest'
import { BASIC_SCIENCE_EXAMPLES, DEFAULT_METHODOLOGY_ID, DISCIPLINE_EXAMPLES, isMethodologyId, METHODOLOGIES, mungerBaselineBlock, MUNGER_CHALLENGE_BLOCK, MUNGER_SYNTH_BLOCK, resolveMethodology } from '../../src/debate/methodology'
import { buildBuilderPrompt, buildBuilderRoundPrompt, buildChallengerPrompt, buildSynthesizerPrompt } from '../../src/debate/debate'
import { normalizeConfig } from '../../src/index'

describe('domain-agnostic decision baseline', () => {
  it('states all five notions with explicit deliverables and no domain-specific metrics', () => {
    const block = mungerBaselineBlock('selection')
    for (const marker of ['① 大问题与硬约束', '② 同口径量化', '③ 逆向失败模式', '④ 多学科交叉', '⑤ 多因素共同作用']) {
      expect(block).toContain(marker)
    }
    expect(block).toContain('一到两件')
    expect(block).toContain('主矛盾排序')
    expect(block).toContain('本局后续轮次')
    expect(block).toContain('逐轮累加')
    expect(block).toContain('不同口径不许混比')
    expect(block).toContain('核心效果')
    expect(block).toContain('指标由题目决定')
    expect(block).not.toContain('盈利能力')
    expect(block).toContain('叠加、放大或相互抵消')
    expect(block).not.toContain('适用边界')
    expect(block).not.toContain('改选另一候选')
    expect(block).toContain('示例')
    expect(block).toContain(DISCIPLINE_EXAMPLES.selection)
    expect(block).not.toContain(DISCIPLINE_EXAMPLES.causal)
    expect(block).toContain(BASIC_SCIENCE_EXAMPLES)
    expect(block).toContain('物理/化学/生物')
    for (const jargon of ['ETF', '基金', '管理费', '最大回撤', '夏普']) {
      expect(block).not.toContain(jargon)
    }
  })

  it('is wired into builder, round, challenger and synthesizer prompts', () => {
    const lenses = [{ id: 'cost', name: '成本', description: 'd' }]
    expect(buildBuilderPrompt('要不要上 K8s?', lenses, 'selection')).toContain(mungerBaselineBlock('selection'))
    expect(buildBuilderRoundPrompt('要不要上 K8s?', 'x', 1, 3)).toContain(mungerBaselineBlock('selection'))
    const challenger = buildChallengerPrompt('要不要上 K8s?', 'x', '', 1, 3)
    expect(challenger).toContain(MUNGER_CHALLENGE_BLOCK)
    expect(challenger).toContain('一到两件事')
    expect(challenger).toContain('回避了主矛盾')
    expect(challenger).toContain('叠加/抵消关系')
    expect(challenger).toContain('示例非硬性科目')
    expect(buildSynthesizerPrompt('要不要上 K8s?', 'x', 'selection')).toContain(MUNGER_SYNTH_BLOCK)
  })
})

describe('MethodologySpec selection (ADR-0046)', () => {
  it('resolves explicit ids and falls back to munger-v1 for missing or unknown ids', () => {
    expect(DEFAULT_METHODOLOGY_ID).toBe('munger-v1')
    expect(isMethodologyId('none')).toBe(true)
    expect(isMethodologyId('munger-v1')).toBe(true)
    expect(isMethodologyId('agenda-v1')).toBe(false)
    expect(resolveMethodology('none').id).toBe('none')
    expect(resolveMethodology(undefined).id).toBe('munger-v1')
    expect(resolveMethodology('legacy-unknown').id).toBe('munger-v1')
    expect(METHODOLOGIES['munger-v1'].version).toBe('1')
  })

  it('none injects no methodology blocks into any of the four prompts', () => {
    const none = METHODOLOGIES.none
    const lenses = [{ id: 'cost', name: '成本', description: 'd' }]
    const builder = buildBuilderPrompt('要不要上 K8s?', lenses, 'selection', '', none)
    expect(builder).not.toContain(mungerBaselineBlock('selection'))
    expect(builder).toContain('问题: 要不要上 K8s?')
    const round = buildBuilderRoundPrompt('要不要上 K8s?', 'x', 1, 3, '', '', none)
    expect(round).not.toContain(mungerBaselineBlock('selection'))
    const challenger = buildChallengerPrompt('要不要上 K8s?', 'x', '', 1, 3, '', '', none)
    expect(challenger).not.toContain(MUNGER_CHALLENGE_BLOCK)
    expect(challenger.match(/通用五问必查/g)?.length ?? 0).toBe(0)
    const synth = buildSynthesizerPrompt('要不要上 K8s?', 'x', 'selection', none)
    expect(synth).not.toContain(MUNGER_SYNTH_BLOCK)
    expect(synth).toContain('## 决策摘要')
  })

  it('normalizeConfig records methodology and rejects unknown ids', () => {
    const def = normalizeConfig({})
    if (!('config' in def)) throw new Error('bad')
    expect(def.config.methodology).toBe('munger-v1')
    const none = normalizeConfig({ methodology: 'none' })
    if (!('config' in none)) throw new Error('bad')
    expect(none.config.methodology).toBe('none')
    expect(normalizeConfig({ methodology: 'agenda-v1' })).toEqual({ error: 'unsupported-methodology: agenda-v1' })
  })
})
