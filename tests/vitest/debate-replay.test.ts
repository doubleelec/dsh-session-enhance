import { describe, expect, it } from 'vitest'
import { computeRoundMetrics, evaluateStopDecision, toDebateRound, buildStructuredSynthesisFallback } from '../../src/debate/debate'

describe('debate replay baseline (S33)', () => {
  it('replays a selection case: audit block prevents fake convergence, then fallback is structured', () => {
    const builder1 = [
      'agree=false',
      'answer=选A',
      '## 详细论证',
      '第一条证据是用户增长放缓并且留存下降。',
      '第二条证据是交付周期过长导致机会成本上升。',
      '第三条证据是当前架构维护成本持续增加。',
      '第四条证据是关键依赖升级风险不可控。',
    ].join('\n')
    const challenger1 = 'agree=false\nanswer=选A\n## 详细论证\n我不同意但没引用。\n本轮没有新增缺口'
    const r1 = toDebateRound(1, builder1, challenger1, '')
    expect(r1.metrics?.blockedByAudit).toBe(true)
    expect(evaluateStopDecision([r1], 5)).toBe('evidence_insufficient')

    const fallback = buildStructuredSynthesisFallback({ question: '选A还是B？', rounds: [r1], stopReason: 'evidence_insufficient', maxRounds: 5, gapSpans: [] })
    expect(fallback).toContain('## 决策摘要')
    expect(fallback).toContain('## 成果地图')
    expect(fallback).not.toContain('undefined')
  })

  it('replays a convergence case: second no-material-change round can converge', () => {
    const r1 = toDebateRound(1, 'agree=true\nanswer=上 K8s\n本轮没有新增缺口', 'agree=true\nanswer=上K8s。\n本轮没有新增观点', '')
    const r2 = toDebateRound(2, 'agree=true\nanswer=上 K8s\n本轮没有新增缺口', 'agree=true\nanswer=上K8s。\n本轮没有新增观点', 'prev', 0, undefined, undefined, r1)
    expect(evaluateStopDecision([r1], 5)).toBe('framework_aligned')
    expect(evaluateStopDecision([r1, r2], 5)).toBe('convergence')
    expect(computeRoundMetrics(r2, r1).blockedByAudit).toBe(false)
  })
})
