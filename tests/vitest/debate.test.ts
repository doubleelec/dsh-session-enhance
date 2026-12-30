import { describe, expect, it } from 'vitest'
import {
  containsBannedPhrase,
  isConverged,
  isSaturated,
  isOneSidedAccept,
  isTopicLoop,
  normalizeAnswer,
  buildBuilderPrompt,
  buildBuilderRoundPrompt,
  buildChallengerPrompt,
  toDebateRound,
  roundConverged,
  evaluateStopDecision,
  auditQuotes,
  QUOTABLE_MIN_LEN,
  QUOTE_FRAG_LEN,
  QUOTE_HIT_ALERT,
  STOP_PROTOCOL_VERSION,
  classifyQuestion,
  extractSessionContext,
  parseAgree,
  parseAnswer,
  detectNewInfo,
  normalizeAuditThresholds,
  hasNewInfoSignal,
  slimHandoff,
  parsePendingItems,
  normalizePending,
  pendingStalled,
  formatPendingFocus,
  changesOf,
  buildFallbackSummary,
  extractDecisionSummary,
  stripDecisionSummary,
  buildSynthesizerPrompt,
  renderTranscriptForSynthesizer,
  isSettledDefLine,
  DECISION_SECTION,
  PENDING_MAX_ITEMS,
  convergedAtCap,
  extractPointers,
  auditPointers,
  parseGaps,
  gapAge,
  missingSections,
  isMirrorNoise,
  isContinuationHint,
  isHoldControlText,
  needsQuestionRefinement,
  buildQuestionRefinePrompt,
  validateRefinedQuestion,
  evaluateStopGates,
  changeSimilarity,
  type DebateRound,
  type TranscriptEntry,
  parseRoundControl,
  isControlUsable,
  buildControlRepairPrompt,
  ROUND_SCHEMA_VERSION,
} from '../../src/debate/debate'
import { normalizeConfig, extractModelEcho, isRouteIneffective, resolveAuto, readSessionEventsById, refineQuestionWithAi, settledDefsOf, settledItemsOfSession, stepOpen, stepRound, stepSynthesize, sessions, __testControllers, stepOpenResident, stepRoundResident, stepOpenSingle, stepRoundSingle, buildDebateForkSeed, createSingleThread, recordRoundAndJudge, interruptMarkOf, parentBusyOf, interruptPlanOf, interruptParentErrorOf, HOLD_TOOL_NAME, HOLD_SETTLEMENT_GRACE_MS, shouldHoldResolve, holdReturnTextOf, holdRoundLineOf, holdRoundTextOf, holdPromptOf, holdSettledRoundOf, schedulePlaceholderClose, closePlaceholderTurn, waitForDebateSettlement, notifyHoldSettled, executeHoldTool, runHostDebate, mirrorSourceOf, mainNodeSourceOf, appendMirror, MIRROR_SOURCE_KIND, MAIN_NODE_SOURCE_KIND, MAIN_NODE_SOURCE_MARKER, MAIN_NODE_ID_PREFIX, MIRROR_SUMMARY_MAX } from '../../src/index'
import { toolAllowFor, resolveToolAllow, cageLabel, visibleNamesOf, scopedToolGuard, turnVerdict, DEBATER_TOOL_ALLOW, SYNTH_TOOL_ALLOW, STEP_STALL_MS, STEP_HARD_CAP_MS } from '../../src/host/cage'
import { extractHandoffConclusion, heartbeatOf, epochStopReason, epochStopDetail, isRetriableTurnError, isToolCallProtocolError, annotateTurnError, driveResidentTurn, createResidentPair } from '../../src/host/resident'
import { settledItemsOf } from '../../src/debate/debate'
import { defaultLensIds, findLens, LENS_TEMPLATES } from '../../src/debate/lenses'
import { splitSections } from '../../src/client/sections'

describe('panel sections', () => {
  it('splitSections 三段原样落位,制图员五件套走 rest', () => {
    const s = splitSections('## 结论摘要\n立场 A\n## 详细论证\n论证 B\n## 本轮变化\n变化 C')
    expect(s.summary).toBe('立场 A')
    expect(s.detail).toBe('论证 B')
    expect(s.delta).toBe('变化 C')
    expect(s.rest).toBe('')
    // 制图员输出没有三段标题:整段原样展示,不进分段。
    const m = splitSections('1. 视角清单:成本\n2. 论证表:……')
    expect(m.rest).toBe('1. 视角清单:成本\n2. 论证表:……')
    expect(m.summary).toBe('')
  })
})

describe('normalizeAnswer', () => {
  it('去空白标点且大小写不敏感', () => {
    expect(normalizeAnswer('上 K8s,能！')).toBe(normalizeAnswer('上k8s能'))
  })
  it('空串归一后仍为空', () => {
    expect(normalizeAnswer('   ')).toBe('')
  })
})

describe('isConverged', () => {
  it('双 agree + 同答案 → 收敛', () => {
    expect(isConverged(true, true, '选 A 方案。', '选A方案')).toBe(true)
  })
  it('任一方未 agree → 不收敛', () => {
    expect(isConverged(true, false, '选 A', '选 A')).toBe(false)
  })
  it('答案不同 → 不收敛', () => {
    expect(isConverged(true, true, '选 A', '选 B')).toBe(false)
  })
  it('空答案 → 不收敛', () => {
    expect(isConverged(true, true, '', '')).toBe(false)
  })
})

describe('isSaturated', () => {
  const round = (hasNewInfo: boolean): DebateRound => ({
    round: 1, builderAnswer: 'a', builderAgree: false,
    challengerAnswer: 'b', challengerAgree: false, hasNewInfo, builderRelayChars: 0,
    protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null,
    quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
  })
  it('空轮次不饱和', () => {
    expect(isSaturated([])).toBe(false)
  })
  it('末轮无新信息 → 饱和', () => {
    expect(isSaturated([round(true), round(false)])).toBe(true)
  })
  it('末轮有新信息 → 不饱和', () => {
    expect(isSaturated([round(false), round(true)])).toBe(false)
  })
})

describe('containsBannedPhrase', () => {
  it('检出第五态黑话', () => {
    expect(containsBannedPhrase('总体可行,建议上')).toContain('总体可行')
  })
  it('干净文本无命中', () => {
    expect(containsBannedPhrase('已支撑:需求 §3.2 给出 5000 TPS')).toEqual([])
  })
})

describe('lenses', () => {
  it('四模板齐全且每类有默认 lens', () => {
    for (const t of ['selection', 'review', 'tradeoff', 'causal'] as const) {
      expect(LENS_TEMPLATES[t].defaultLenses.length).toBeGreaterThan(0)
      expect(defaultLensIds(t).length).toBe(LENS_TEMPLATES[t].defaultLenses.length)
    }
  })
  it('findLens 跨题型可查', () => {
    expect(findLens('metric')?.name).toBe('指标完备')
    expect(findLens('nope')).toBeUndefined()
  })
})

describe('normalizeConfig', () => {
  it('只收三模型+轮数,无问题也通过', () => {
    const r = normalizeConfig({})
    expect('config' in r).toBe(true)
    if ('config' in r) {
      expect(r.config.maxRounds).toBe(5)
      expect(r.config.builder).toEqual({ provider: 'local-proxy', model: 'free-auto' })
      expect(r.config.challenger).toEqual({ provider: 'local-proxy', model: 'free-auto' })
      expect(r.config.synthesizer).toEqual({ provider: 'local-proxy', model: 'free-auto' })
      expect(r.config.auto).toBeUndefined()
    }
  })
  it('轮数钳制 1~20(上限 20:10 轮题刚好压线,超 20 未收敛多半真谈不拢)', () => {
    const r = normalizeConfig({ maxRounds: 99 })
    if ('config' in r) expect(r.config.maxRounds).toBe(20)
    const lo = normalizeConfig({ maxRounds: 0 })
    if ('config' in lo) expect(lo.config.maxRounds).toBe(1)
    const ok = normalizeConfig({ maxRounds: 20 })
    if ('config' in ok) {
      expect(ok.config.maxRounds).toBe(20)
      // 没被钳:不留痕。
      expect(ok.config.note).toBeUndefined()
    }
  })
  it('轮数被钳时留痕:静默丢配置比报错更糟', () => {
    const r = normalizeConfig({ maxRounds: 30 })
    if (!('config' in r)) throw new Error('bad')
    expect(r.config.maxRounds).toBe(20)
    expect(r.config.note).toContain('30')
    expect(r.config.note).toContain('20')
  })
  it('制图 prompt:总结语言铁律(术语展开/依据说人话/下一步可执行)', () => {
    const p = buildSynthesizerPrompt('按任务还是按仓划分?', '[R1 #1 builder] xxx')
    // 术语第一次出现必须展开,不能扔缩写。
    expect(p).toMatch(/术语.*展开|缩写|第一次出现/)
    // 依据不许只甩编号,必须一句话说清内容。
    expect(p).toMatch(/只写编号|编号.*内容|不许只/)
    // 下一步必须可执行:查什么/跑什么/找谁,缺一不可。
    expect(p).toMatch(/查什么|跑什么|找谁|可执行/)
  })
  it('兜底收尾:结论行说人话,不甩编号', () => {
    const mk = (over: Partial<DebateRound> = {}): DebateRound => ({
      round: 1, builderAnswer: 'a', builderAgree: true,
      challengerAnswer: 'a', challengerAgree: true, hasNewInfo: true, builderRelayChars: 0,
      protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null,
      quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
      ...over,
    })
    const s = buildFallbackSummary('上不上 K8s?', [mk()], 'convergence', 5)
    // 停机说法展开,不只说"共识收敛"四个字。
    expect(s).toMatch(/第 1 轮|提前|收敛/)
    // 依据行不出现裸编号引用。
    expect(s).not.toMatch(/\[R\d+#\d+\]/)
  })
  it('目标工作区:透传 targetCwd,空串不进 config', () => {
    const withCwd = normalizeConfig({ maxRounds: 2, targetCwd: 'D:\\proj\\ai_proxy' })
    if (!('config' in withCwd)) throw new Error('bad')
    expect(withCwd.config.targetCwd).toBe('D:\\proj\\ai_proxy')
    const empty = normalizeConfig({ maxRounds: 2, targetCwd: '  ' })
    if (!('config' in empty)) throw new Error('bad')
    expect(empty.config.targetCwd).toBeUndefined()
    const missing = normalizeConfig({ maxRounds: 2 })
    if (!('config' in missing)) throw new Error('bad')
    expect(missing.config.targetCwd).toBeUndefined()
  })
})

describe('extractModelEcho', () => {
  it('提取 MODEL: 回显', () => {
    expect(extractModelEcho('xxx\nMODEL:local-proxy/ds4-flash-nothink\n')).toBe('local-proxy/ds4-flash-nothink')
  })
  it('无回显返回 null', () => {
    expect(extractModelEcho('没有回显')).toBeNull()
  })
  it('unknown 是没信息不是相同信息:双方都 unknown 不判路由失效', () => {
    const diff = { builder: { provider: 'local-proxy', model: 'a' }, challenger: { provider: 'local-proxy', model: 'b' } }
    expect(isRouteIneffective('unknown', 'unknown', diff.builder, diff.challenger)).toBe(false)
    expect(isRouteIneffective('UNKNOWN', 'unknown', diff.builder, diff.challenger)).toBe(false)
    expect(isRouteIneffective(null, 'x/y', diff.builder, diff.challenger)).toBe(false)
    // 双方报出具体且相同的回显、但配置不同 → 才判失效。
    expect(isRouteIneffective('local-proxy/a', 'local-proxy/a', diff.builder, diff.challenger)).toBe(true)
    expect(isRouteIneffective('local-proxy/a', 'local-proxy/b', diff.builder, diff.challenger)).toBe(false)
    // 配置相同 → 本来就是单模型双角色,不判。
    const same = { builder: { provider: 'local-proxy', model: 'a' }, challenger: { provider: 'local-proxy', model: 'a' } }
    expect(isRouteIneffective('local-proxy/a', 'local-proxy/a', same.builder, same.challenger)).toBe(false)
  })
})

describe('classifyQuestion', () => {
  it('评审信号 → review', () => {
    expect(classifyQuestion('架构设计能满足性能指标吗').questionType).toBe('review')
  })
  it('权衡信号 → tradeoff', () => {
    expect(classifyQuestion('稳定还是快,哪个优先').questionType).toBe('tradeoff')
  })
  it('因果信号 → causal', () => {
    expect(classifyQuestion('为什么这个接口这么慢').questionType).toBe('causal')
  })
  it('默认 → selection', () => {
    expect(classifyQuestion('上不上 K8s').questionType).toBe('selection')
  })
})

describe('extractSessionContext', () => {
  it('提取最近 user/assistant 文本,跳过面板镜像残留', () => {
    const events = [
      { type: 'user/message', data: { message: { content: 'Redis 压测过了,扛不住' } } },
      { type: 'user/message', data: { message: { content: '辩论开题:执行辩论单 x' } } },
      { type: 'assistant/message', data: { message: { content: '收到' } } },
    ]
    const ctx = extractSessionContext(events)
    expect(ctx).toContain('Redis 压测过了')
    expect(ctx).not.toContain('辩论开题')
  })
  it('较早的任务背景不应因最近 10 条确认消息而丢失', () => {
    const events = [
      { type: 'user/message', data: { content: '我们正在评估迁移到 PostgreSQL，重点关注回滚窗口与复制延迟。' } },
      ...Array.from({ length: 12 }, (_, i) => ({ type: i % 2 === 0 ? 'user/message' : 'assistant/message', data: { content: i % 2 === 0 ? '确认，继续。' : '收到，我继续处理。' } })),
    ]
    expect(extractSessionContext(events)).toContain('迁移到 PostgreSQL')
    expect(extractSessionContext(events)).not.toContain('收到，我继续处理')
  })
  it('读取 DSH SessionEvent 的 message.content 文本块形状', () => {
    const events = [
      { type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: '先前已确认迁移计划需保留 PostgreSQL 复制延迟检查。' }] } } },
      ...Array.from({ length: 12 }, (_, i) => ({ type: i % 2 === 0 ? 'user/message' : 'assistant/message', data: { message: { role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text: i % 2 === 0 ? '继续。' : '收到。' }] } } })),
    ]
    expect(extractSessionContext(events)).toContain('PostgreSQL 复制延迟检查')
  })
  it('对话中提到内部链路名不应导致整条历史被丢弃', () => {
    const substantive = '我们前面已经确认：HTTP 建单负责启动，且 runDebateLoop 仅是插件里的内部函数名，不是当前用户问题。'
    const events = [{ type: 'assistant/message', data: { content: substantive } }]
    expect(extractSessionContext(events)).toContain('HTTP 建单负责启动')
  })
  it('不把单独的继续确认当成背景消息', () => {
    const events = [
      { type: 'user/message', data: { content: '我们已经决定先保持 SSH 发布通道，HTTPS 作为备用。' } },
      { type: 'user/message', data: { content: '那请继续吧。' } },
    ]
    expect(extractSessionContext(events)).toContain('保持 SSH 发布通道')
    expect(extractSessionContext(events)).not.toContain('那请继续吧')
  })
  it('忽略触发噪声后仍能向前找较早的任务背景', () => {
    const events = [
      { type: 'user/message', data: { content: '我们正在评估迁移到 PostgreSQL，重点关注回滚窗口与复制延迟。' } },
      ...Array.from({ length: 12 }, (_, i) => ({ type: i % 2 === 0 ? 'user/message' : 'assistant/message', data: { content: i % 2 === 0 ? '确认，继续。' : '收到' } })),
    ]
    expect(extractSessionContext(events)).toContain('迁移到 PostgreSQL')
  })
  it('空事件返回空串', () => {
    expect(extractSessionContext([])).toBe('')
  })
  it('剥离 [Model:] 自报行与子代理 relay 噪声,保留里程碑里的具体辩题', () => {
    const events = [
      { type: 'user/message', data: { content: '[Model: opencode-iceman]\n📍 第 3/5 轮小结\n- 判定：R3 ✅' } },
      { type: 'user/message', data: { source: { kind: 'agent-message' }, content: 'Agent session-abc sent a message: \nping:请返回评审' } },
      { type: 'user/message', data: { content: '这两个 ETF 哪个更适合做电力基建？' } },
    ]
    const ctx = extractSessionContext(events)
    expect(ctx).toContain('这两个 ETF 哪个更适合做电力基建？')
    expect(ctx).toContain('第 3/5 轮小结')
    expect(ctx).not.toContain('[Model:')
    expect(ctx).not.toContain('sent a message')
  })
})

describe('resolveAuto', () => {
  it('readSessionEventsById: DSH 0.4 ctx.sessions 直接是 SessionStore,get(id) 即 Session', async () => {
    const evs = [{ type: 'user/message', data: { content: '这两个 ETF 哪个更适合？' } }]
    const ctx = {
      get(name: string) {
        return name === 'sessions' ? {
          get(id: string) { return id === 'sid-1' ? { snapshotEvents: () => evs } : undefined },
        } : undefined
      },
    }
    await expect(readSessionEventsById(ctx, 'sid-1')).resolves.toBe(evs)
    await expect(readSessionEventsById(ctx, 'sid-unknown')).resolves.toEqual([])
    await expect(readSessionEventsById(ctx, '')).resolves.toEqual([])
  })
  it('readSessionEventsById: 兼容 store 包装和 { session } 返回形状', async () => {
    const evs = [{ type: 'user/message', data: { content: '问题' } }]
    const ctx = {
      get(name: string) {
        return name === 'sessions' ? {
          store: { get: () => ({ session: { snapshotEvents: () => evs } }) },
        } : undefined
      },
    }
    await expect(readSessionEventsById(ctx, 'sid-1')).resolves.toBe(evs)
  })
  it('readSessionEventsById: 活体缺失时回退持久化层 open(read)', async () => {
    const evs = [{ type: 'user/message', data: { content: '冷历史' } }]
    let closed = false
    const ctx = {
      get(name: string) {
        if (name === 'sessions') return { get: () => undefined }
        if (name === 'sessionPersistence') {
          return {
            async open(id: string, access: string) {
              expect(id).toBe('sid-cold')
              expect(access).toBe('read')
              return { read: async () => ({ events: evs }), close: async () => { closed = true } }
            },
          }
        }
        return undefined
      },
    }
    await expect(readSessionEventsById(ctx, 'sid-cold')).resolves.toBe(evs)
    expect(closed).toBe(true)
  })
  it('hint 优先当问题', () => {
    const auto = resolveAuto([], '主库延迟高怎么办')
    expect(auto?.question).toBe('主库延迟高怎么办')
    expect(auto?.questionType).toBe('causal')
  })
  it('无 hint 跳过单独确认并取最近的实质 user 消息', () => {
    const auto = resolveAuto([
      { type: 'user/message', data: { content: '架构满足指标吗' } },
      { type: 'user/message', data: { content: '那请继续吧。' } },
    ], '')
    expect(auto?.question).toBe('架构满足指标吗')
    expect(auto?.questionType).toBe('review')
  })
  it('hint 是承接语则视为无 hint,回落到真正的用户问题', () => {
    // 线上实测:用户在输入框随手写"就以上问题继续辩论",hint 直接当问题,
    // 整局问题/文件名/结论全跟着错(文件名"就以上问题继续辩论",内容看不出在谈管理架构)。
    const events = [
      { type: 'user/message', data: { content: '怎样的管理架构更适合 agent 编程' } },
    ]
    for (const h of ['就以上问题继续辩论', '针对上面的问题继续', '接着刚才的再谈一轮', '以上,继续']) {
      const auto = resolveAuto(events, h)
      expect(auto?.question).toBe('怎样的管理架构更适合 agent 编程')
    }
    // hint 本身就是完整新问题 → 照常用,不误杀。
    const real = resolveAuto(events, '主库延迟高怎么办')
    expect(real?.question).toBe('主库延迟高怎么办')
  })
  it('请再次就这个问题辩论吧:承接语识别为无实质问题并回落到上一具体问题', () => {
    for (const h of ['请再次就这个问题辩论吧。', '再就这个问题辩一轮', '请就这个问题再辩论一次', '就这个问题重新辩论']) {
      expect(isContinuationHint(h)).toBe(true)
      const auto = resolveAuto([
        { type: 'user/message', data: { content: '这两个 ETF 哪个更适合做电力基建？' } },
        { type: 'user/message', data: { content: h } },
      ], h)
      expect(auto.question).toBe('这两个 ETF 哪个更适合做电力基建？')
      expect(auto.questionType).toBe('selection')
      // 背景包不再混入无信息承接语。
      expect(auto.context).toBe('这两个 ETF 哪个更适合做电力基建？')
    }
  })
  it('混合消解:触发判定只管初筛,控制语确定性拦截,AI 结果做校验', () => {
    // 触发:含指代 + 继续/再辩指令(不管人类怎么组合)
    for (const t of ['请再次就这个问题辩论吧。', '再就这个聊一轮', '把前面那个再过一遍', '继续']) {
      expect(needsQuestionRefinement(t)).toBe(true)
    }
    // 自包含问题不触发 AI
    for (const t of ['这两个 ETF 哪个更适合做电力基建？', '主库延迟高怎么办', '上 K8s?']) {
      expect(needsQuestionRefinement(t)).toBe(false)
    }
    // 机器控制语确定性拦截
    expect(isHoldControlText('开放辩论「x」已在后台启动,会话 id 是 se-1。请循环执行：调用 debate_hold_foreground')).toBe(true)
    expect(isHoldControlText('这两个 ETF 哪个更适合做电力基建？')).toBe(false)
    // 校验:合法重写通过;空/UNRESOLVED/控制语/仍是指代全拒绝
    const fb = '这两个 ETF 哪个更适合做电力基建？'
    expect(validateRefinedQuestion('若必须在 159611 与 159326 中二选一，应选哪个？', fb)).toBe('若必须在 159611 与 159326 中二选一，应选哪个？')
    for (const bad of ['', 'UNRESOLVED', '请循环执行 debate_hold_foreground', '请再次就这个问题辩论吧']) {
      expect(validateRefinedQuestion(bad, fb)).toBeNull()
    }
    expect(buildQuestionRefinePrompt({ candidate: '请再次就这个问题辩论吧', context: fb, fallbackQuestion: fb })).toContain('UNRESOLVED')
    // 模型自报行/Markdown 包装剥离后取实质问题
    expect(validateRefinedQuestion('[Model: opencode-iceman]', fb)).toBeNull()
    expect(validateRefinedQuestion('[Model: opencode-iceman]\n若必须在 159611 与 159326 中二选一，应选哪个？', fb))
      .toBe('若必须在 159611 与 159326 中二选一，应选哪个？')
    expect(validateRefinedQuestion('"若必须在 159611 与 159326 中二选一，应选哪个？"', fb))
      .toBe('若必须在 159611 与 159326 中二选一，应选哪个？')
  })
  it('refineQuestionWithAi:指代触发 AI 改写;自包含问题与控制语零调用;模型失败回落', async () => {
    const events = [
      { type: 'user/message', data: { content: '这两个 ETF 哪个更适合做电力基建？' } },
      { type: 'user/message', data: { content: '请再次就这个问题辩论吧。' } },
    ]
    const base = resolveAuto(events, '')
    const calls: string[] = []
    const reply = '若必须在 159611 与 159326 中二选一做“电力行业ETF”单一持仓，应选哪个？'
    const subs = {
      startActivation: async (spec: any) => {
        calls.push(String(spec.prompt[0].text))
        return { result: Promise.resolve({ output: [{ type: 'text', text: reply }], stopReason: 'completed' }), dispose: async () => {} }
      },
    }
    const parent = { session: { id: 'p1', snapshotEvents: () => events } }
    const out = await refineQuestionWithAi({ auto: base, hint: '请再次就这个问题辩论吧。', subagents: subs as any, parent: parent as any, sessionId: 's1', route: { provider: 'local-proxy', model: 'free-auto' }, signal: new AbortController().signal })
    expect(calls.length).toBe(1)
    expect(out.question).toBe(reply)
    expect(out.questionType).toBe('selection')
    // 自包含问题不调 AI
    calls.length = 0
    const plain = resolveAuto([{ type: 'user/message', data: { content: '主库延迟高怎么办' } }], '')
    const out2 = await refineQuestionWithAi({ auto: plain, hint: '主库延迟高怎么办', subagents: subs as any, parent: parent as any, sessionId: 's1', route: { provider: 'local-proxy', model: 'free-auto' }, signal: new AbortController().signal })
    expect(calls.length).toBe(0)
    expect(out2.question).toBe('主库延迟高怎么办')
    // 模型炸了回落 baseAuto
    const badSubs = { startActivation: async () => { throw new Error('model down') } }
    const out3 = await refineQuestionWithAi({ auto: base, hint: '请再次就这个问题辩论吧。', subagents: badSubs as any, parent: parent as any, sessionId: 's1', route: { provider: 'local-proxy', model: 'free-auto' }, signal: new AbortController().signal })
    expect(out3.question).toBe(base.question)
    // 显式 force=true 时,自包含问题也允许 AI 润色/优化
    calls.length = 0
    const out4 = await refineQuestionWithAi({ auto: plain, hint: '主库延迟高怎么办', subagents: subs as any, parent: parent as any, sessionId: 's1', route: { provider: 'local-proxy', model: 'free-auto' }, signal: new AbortController().signal, force: true })
    expect(calls.length).toBe(1)
    expect(out4.question).toBe(reply)
  })
  it('承接语+system-reminder+闲聊后回落到真实用户问题', () => {
    const events = [
      { type: 'user/message', data: { content: '这两个 ETF 哪个更适合做电力基建？' } },
      { type: 'assistant/message', data: { content: '先看暴露差异。' } },
      { type: 'user/message', data: { content: '就这个问题重新辩论' } },
      { type: 'user/message', data: { content: '<system-reminder>\nTime sampled...\n</system-reminder>' } },
      { type: 'user/message', data: { content: '好吧，先停在这里。' } },
      { type: 'user/message', data: { content: '我在做测试，随便说句话吧' } },
    ]
    const auto = resolveAuto(events, '就这个问题重新辩论')
    expect(auto?.question).toBe('这两个 ETF 哪个更适合做电力基建？')
  })
})

describe('session context prompts', () => {
  const lenses = [{ id: 'cost', name: '成本', description: 'd' }]
  it('背景包拼入建构者 prompt', () => {
    const p = buildBuilderPrompt('上 K8s?', lenses, 'selection', 'Redis 已验证扛不住')
    expect(p).toContain('Redis 已验证扛不住')
  })
  it('无背景时不出现背景段', () => {
    const p = buildBuilderPrompt('上 K8s?', lenses, 'selection')
    expect(p).not.toContain('背景(')
  })
  it('背景包拼入挑战者 prompt', () => {
    const p = buildChallengerPrompt('上 K8s?', '建构输出', '', 1, 5, '主库指 db-primary')
    expect(p).toContain('主库指 db-primary')
  })
})

describe('stop protocol', () => {
  it('S28 结构化 control: 合法 JSON 可解析并标记 usable', () => {
    const text = `## 结论摘要
主问题: 选 A 还是 B
判据: 成本
价值判断: 偏向稳
正文
\n\`\`\`json
{"schema_version":1,"main_question":"选 A 还是 B","criterion":"成本","value_judgment":"偏向稳","answer":"选 A","agree":false,"pending":[{"id":"p1","text":"补成本数据","priority":"high","close_condition":"给出报价"}],"claims":[{"id":"c1","text":"A 更便宜","kind":"fact","status":"inferred","evidence_ids":["e1"]}],"evidence":[{"id":"e1","claim_id":"c1","status":"missing"}],"concessions":[]}
\`\`\``
    const p = parseRoundControl(text, 'builder', 1)
    expect(p.control.schema_version).toBe(ROUND_SCHEMA_VERSION)
    expect(p.control.answer).toBe('选 A')
    expect(p.control.pending[0].id).toBe('p1')
    expect(isControlUsable(p)).toBe(true)
  })

  it('S28 legacy 兼容: 无 JSON 仍按旧协议可用', () => {
    const p = parseRoundControl('## 结论摘要\n主问题: x\n判据: y\n价值判断: z\n\nagree=false\nanswer=先 A\n待决清单=补数据', 'builder', 1)
    expect(p.meta.source).toBe('legacy')
    expect(isControlUsable(p)).toBe(true)
    expect(p.control.pending[0].text).toContain('补数据')
  })

  it('S28 坏 JSON: 标记为不可用并可生成修复提示', () => {
    const bad = '## 结论摘要\nx\n```json\n{"schema_version":1,"answer":\n```'
    const p = parseRoundControl(bad, 'challenger', 2)
    expect(isControlUsable(p)).toBe(false)
    expect(p.meta.errors.join(' ')).toContain('invalid structured control json')
    const prompt = buildControlRepairPrompt(bad, p.meta.errors)
    expect(prompt).toContain('schema_version')
  })

  it('S28 toDebateRound 写入 control 与 parseMeta', () => {
    const rec = toDebateRound(2, 'agree=true\nanswer=上 K8s', 'agree=true\nanswer=上K8s。', '旧文本')
    expect(rec.builderControl?.agree).toBe(true)
    expect(rec.challengerControl?.answer).toContain('上K8s')
    expect(rec.parseMeta?.builder.source).toBe('legacy')
  })

  it('S28 malformed structured control 不伪造收敛', () => {
    const bad = '```json\n{"schema_version":1,"answer":"选A"}\n```' // missing agree/framing
    const rec = toDebateRound(1, bad, bad, '')
    expect(roundConverged(rec)).toBe(false)
    expect(rec.parseMeta?.builder.errors.length).toBeGreaterThan(0)
  })

  it('S29 首轮双 agree 仅为 framework_aligned, 不算收敛', () => {
    const r1 = toDebateRound(1, 'agree=true\nanswer=选A\n本轮没有新增缺口', 'agree=true\nanswer=选A\n本轮没有新增观点', '')
    expect(roundConverged(r1)).toBe(true)
    expect(evaluateStopDecision([r1], 5)).toBe('framework_aligned')
    const r2 = toDebateRound(2, 'agree=true\nanswer=选A\n本轮没有新增缺口', 'agree=true\nanswer=选A\n本轮没有新增观点', 'prev')
    expect(evaluateStopDecision([r1, r2], 5)).toBe('convergence')
  })

  it('S29 高优先未决项未清时不收敛', () => {
    const challenger = [
      '```json',
      JSON.stringify({
        schema_version: 1,
        role: 'challenger',
        round: 2,
        framing: { main_question: 'Q', criterion: 'C', value_judgment: 'V' },
        answer: '选A',
        agree: true,
        pending: [{ id: 'p1', text: '关键风险未证实', priority: 'high', close_condition: '给出证据' }],
        claims: [],
        evidence_refs: [],
        concessions: [],
        audit: { missing_sections: [], pointer_missing: [] },
      }),
      '```',
      'agree=true',
      'answer=选A',
    ].join('\n')
    const r1 = toDebateRound(1, 'agree=true\nanswer=选A', 'agree=false\nanswer=选A', '')
    const r2 = toDebateRound(2, 'agree=true\nanswer=选A', challenger, '')
    expect(evaluateStopDecision([r1, r2], 5)).toBe('framework_aligned')
  })

  it('双方 agree 且答案一致、门控全过即收敛,不因 hasNewInfo=true 空烧轮次', () => {
    const a = 'agree=true\nanswer=选A'
    const r1 = toDebateRound(1, a, 'agree=false\nanswer=选A', '')
    const r2 = toDebateRound(2, a, a, a)
    expect(r2.hasNewInfo).toBe(true)
    expect(evaluateStopDecision([r1, r2], 5)).toBe('convergence')
  })

  it('S30 幻觉指针阻断收敛', () => {
    const builder = 'agree=true\nanswer=选A\n## 详细论证\n见 src/not-exist.ts'
    const challenger = 'agree=true\nanswer=选A\n## 详细论证\n同意\n本轮没有新增缺口'
    const r1 = toDebateRound(1, builder, challenger, '', 0, () => false)
    expect(r1.metrics?.blockedByAudit).toBe(true)
    expect(r1.metrics?.reasons).toContain('pointer_hallucination')
    expect(evaluateStopDecision([r1], 5)).toBe('framework_aligned')
    const r2 = toDebateRound(2, builder, challenger, builder, 0, () => false, undefined, r1)
    // persistent audit block => evidence_insufficient
    expect(evaluateStopDecision([r1, r2], 5)).toBe('evidence_insufficient')
  })

  it('S30 低引用命中率阻断收敛', () => {
    const builder = [
      'agree=false',
      'answer=选A',
      '## 详细论证',
      '第一条证据是用户增长放缓并且留存下降。',
      '第二条证据是交付周期过长导致机会成本上升。',
      '第三条证据是当前架构维护成本持续增加。',
      '第四条证据是关键依赖升级风险不可控。',
    ].join('\n')
    const challenger = 'agree=false\nanswer=选A\n## 详细论证\n我不同意但没引用。\n本轮没有新增缺口'
    const r1 = toDebateRound(1, builder, challenger, '')
    expect(r1.quoteAudit.quotableLines).toBeGreaterThanOrEqual(3)
    expect(r1.metrics?.blockedByAudit).toBe(true)
    expect(r1.metrics?.reasons).toContain('citation_hit_low')
    // audit-blocked + not agreed => evidence_insufficient (no fake convergence)
    expect(evaluateStopDecision([r1], 5)).toBe('evidence_insufficient')
  })

  it('S30 审计阈值归一化有安全下限', () => {
    const t = normalizeAuditThresholds({ minCitationHitRate: -1, maxHallucinatedPointerRate: 2, maxMissingSectionRate: 0 })
    expect(t.minCitationHitRate).toBe(0)
    expect(t.maxHallucinatedPointerRate).toBe(1)
    expect(t.maxMissingSectionRate).toBe(0.1)
  })

  it('S31 synthesis 可用性判定与结构化兜底', async () => {
    const mod = await import('../../src/debate/debate')
    expect(mod.isSynthesisUsable('')).toBe(false)
    expect(mod.isSynthesisUsable('undefined')).toBe(false)
    expect(mod.isSynthesisUsable('## 决策摘要\n- 结论:x\n- 建议下一步:\n  1. a\n## 成果地图(五件套)\n1. 视角清单:')).toBe(true)
    const fallback = mod.buildStructuredSynthesisFallback({
      question: 'Q',
      rounds: [toDebateRound(1, 'agree=false\nanswer=A', 'agree=false\nanswer=B', '')],
      stopReason: 'maxRounds',
      maxRounds: 5,
      gapSpans: [],
    })
    expect(fallback).toContain('## 决策摘要')
    expect(fallback).toContain('## 成果地图')
    expect(fallback).toContain('建议下一步')
  })

  it('S31 synthesis 可用性判定与结构化兜底', async () => {
    const mod = await import('../../src/debate/debate')
    expect(mod.isSynthesisUsable('')).toBe(false)
    expect(mod.isSynthesisUsable('undefined')).toBe(false)
    expect(mod.isSynthesisUsable('## 决策摘要\n- 结论:x\n- 建议下一步:\n  1. a\n## 成果地图(五件套)\n1. 视角清单:')).toBe(true)
    const fallback = mod.buildStructuredSynthesisFallback({
      question: 'Q',
      rounds: [toDebateRound(1, 'agree=false\nanswer=A', 'agree=false\nanswer=B', '')],
      stopReason: 'maxRounds',
      maxRounds: 5,
      gapSpans: [],
    })
    expect(fallback).toContain('## 决策摘要')
    expect(fallback).toContain('## 成果地图')
    expect(fallback).toContain('建议下一步')
  })

  it('S32 错误分级给出可执行动作', async () => {
    const mod = await import('../../src/debate/debate')
    const net = mod.classifyDebateError(new Error('network timeout'), 'dispute')
    expect(net.grade).toBe('retriable')
    expect(net.code).toBe('transient_transport')
    expect(net.action).toContain('重试')
    const synth = mod.classifyDebateError(new Error('bad synth'), 'synth')
    expect(synth.grade).toBe('degradable')
    expect(synth.code).toBe('synth_failed')
    const aborted = mod.classifyDebateError(new Error('aborted'), 'dispute')
    expect(aborted.code).toBe('aborted')
  })

  it('parseAgree 只认显式接受(含全角与中文)', () => {
    expect(parseAgree('## 结论摘要\nagree=true\nanswer=上 K8s')).toBe(true)
    expect(parseAgree('agree = True')).toBe(true)
    expect(parseAgree('agree：true')).toBe(true)
    // 回归:JS 的 \b 按 ASCII 词边界算,中文"是"曾因此永远漏判。
    expect(parseAgree('agree=是')).toBe(true)
    expect(parseAgree('agree=是\nanswer=x')).toBe(true)
    expect(parseAgree('接受对方答案=true')).toBe(true)
    expect(parseAgree('接受=true')).toBe(true)
    expect(parseAgree('agree=false')).toBe(false)
    expect(parseAgree('我不同意')).toBe(false)
    expect(parseAgree('')).toBe(false)
    // 不能把 false 误当 true。
    expect(parseAgree('agree=false\nanswer=不接受')).toBe(false)
  })
  it('判定与审计共用同一份解析输入(toDebateRound)', () => {
    const rec = toDebateRound(2, 'agree=true\nanswer=上 K8s', 'agree=true\nanswer=上K8s。', '旧文本')
    expect(rec.round).toBe(2)
    expect(rec.builderAgree).toBe(true)
    expect(rec.challengerAgree).toBe(true)
    expect(roundConverged(rec)).toBe(true)
    expect(rec.hasNewInfo).toBe(true)
    expect(isSaturated([rec])).toBe(false)
    // B5:记录自带协议版本,旧局可追溯。
    expect(rec.protoVersion).toBe(STOP_PROTOCOL_VERSION)
  })
  it('B5 协议版本是单调递增的整数,改解析必先 bump', () => {
    expect(Number.isInteger(STOP_PROTOCOL_VERSION)).toBe(true)
    expect(STOP_PROTOCOL_VERSION).toBeGreaterThanOrEqual(2)
  })
  it('B6 引用审计:命中原文行才算数,标题/自报/短行不算', () => {
    const builderOut = [
      '## 结论摘要',
      '主张一:缓存扛不住峰值,需要上 K8s 做自动扩缩。',
      '主张二:成本可接受,按量付费即可。',
      '短',
      'agree=false',
      'answer=上 K8s',
    ].join('\n')
    const challengerOut = '复述:对方说"主张一:缓存扛不住峰值,需要上 K8s 做自动扩缩。"我反对,因为……'
    const a = auditQuotes(builderOut, challengerOut)
    expect(a.quotableLines).toBe(2)
    expect(a.quotedLines).toBe(1)
    expect(a.hitLines).toEqual([2])
    expect(a.hitRate).toBeCloseTo(0.5)
    // 零引用:不算 0 分,算 null(无可引用行与引用 0 行是两回事)。
    expect(auditQuotes('', '随便写').hitRate).toBeNull()
    expect(auditQuotes('短\nagree=false', '随便写').hitRate).toBeNull()
    // 阈值本身可测:12 字实质句 / 12 字片段 / 0.3 告警线。
    expect(QUOTABLE_MIN_LEN).toBe(12)
    expect(QUOTE_FRAG_LEN).toBe(12)
    expect(QUOTE_HIT_ALERT).toBe(0.3)
  })
  it('B6 片段级:转述式引用(只抄短语)也算命中,纯改写不算', () => {
    const builderOut = '立场修正:共识路径从可信降为可回放不可担保,饱和按信号词在场短路易跑满且无成本闸。'
    // 只抄了"无成本闸成立"式短语 → 命中。
    const hit = auditQuotes(builderOut, 'R2 原文:"无成本闸成立"并列出单步6分钟。我反对。')
    // "无成本闸"只有 4 字 < 12 字片段 → 不命中;换一段长的抄。
    expect(hit.quotedLines).toBe(0)
    const hit2 = auditQuotes(builderOut, '对方说"饱和按信号词在场短路易跑满",这不对。')
    expect(hit2.quotedLines).toBe(1)
    // 纯改写一个字不抄 → 不命中(下限估计,见 ADR-0016)。
    expect(auditQuotes(builderOut, '我觉得你的成本论证有问题。').quotedLines).toBe(0)
  })
  it('饱和判定走 isSaturated(主循环与协议层同源,不再有死代码)', () => {
    const r: DebateRound = { round: 1, builderAnswer: 'a', builderAgree: false, challengerAnswer: 'b', challengerAgree: false, hasNewInfo: false, builderRelayChars: 0, protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null, quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null } }
    expect(isSaturated([r])).toBe(true)
    expect(isSaturated([])).toBe(false)
  })
  it('B1 否定关:否定句不算新增,肯定句才算', () => {
    expect(hasNewInfoSignal('本轮没有新增缺口')).toBe(false)
    expect(hasNewInfoSignal('无新增信息,立场未变')).toBe(false)
    expect(hasNewInfoSignal('未发现新缺口')).toBe(false)
    expect(hasNewInfoSignal('本轮新增缺口:缺压测数据')).toBe(true)
    expect(hasNewInfoSignal('让步:收回 C5')).toBe(true)
    expect(hasNewInfoSignal('立场不变,论证照旧')).toBe(false)
    // 回归:否定只在本行生效,不被上一行污染。
    expect(hasNewInfoSignal('没有新增观点\n本轮补充:压测数据缺口')).toBe(true)
    // 端到端:否定句不应误判为有新增 → 该饱和就饱和。
    expect(detectNewInfo('甲:立场 A', '甲:立场 A。本轮没有新增缺口,也没有让步。')).toBe(false)
  })
  it('B4 交棒瘦身:只保结论摘要 + 本轮变化,详细论证按预算截断', () => {
    const full = [
      '## 结论摘要',
      '应上 K8s。',
      '## 详细论证',
      '细节'.repeat(3000),
      '## 本轮变化',
      '新增:压测口径。',
      'agree=true',
      'answer=应上 K8s',
    ].join('\n')
    const b = slimHandoff(full, 800)
    expect(b.fullChars).toBe(full.length)
    expect(b.briefChars).toBeLessThanOrEqual(880)
    expect(b.truncated).toBe(true)
    expect(b.text).toContain('## 结论摘要')
    expect(b.text).toContain('## 本轮变化')
    expect(b.text).toContain('[对方自报] agree=true answer=应上 K8s')
    expect(b.text).toContain('已略')
    // 短文本不截断。
    const short = slimHandoff('## 结论摘要\n短\n## 详细论证\n也短\n## 本轮变化\n无')
    expect(short.truncated).toBe(false)
    expect(short.briefChars).toBeLessThan(short.fullChars + 40)
  })
  it('parseAnswer 取 answer= 行,缺失回落结论摘要', () => {
    expect(parseAnswer('agree=true\nanswer=上 K8s 稳妥')).toBe('上 K8s 稳妥')
    expect(parseAnswer('answer：上 K8s')).toBe('上 K8s')
    expect(parseAnswer('## 结论摘要\n上 K8s 稳妥\n## 详细论证')).toContain('上 K8s')
    // framing 三行不算答案:answer= 缺失时回落也不能把主问题/判据当成立场。
    expect(parseAnswer('## 结论摘要\n主问题:要不要上 K8s\n判据:峰值扛得住\n价值判断:运维优先\n上 K8s 稳妥\n## 详细论证')).toBe('上 K8s 稳妥')
    expect(parseAnswer('')).toBe('')
  })
  it('detectNewInfo:相同文本无新增,缺口信号算新增', () => {
    expect(detectNewInfo('上 K8s 稳妥', '上 K8s 稳妥')).toBe(false)
    expect(detectNewInfo('上 K8s 稳妥', '上 K8s 稳妥,新增缺口:缺压测数据')).toBe(true)
    expect(detectNewInfo('', '首轮')).toBe(true)
  })
  it('detectNewInfo:显式无新增声明与套话压过信号词,防止空转', () => {
    expect(detectNewInfo('上轮', '没有新增缺口,也没有让步,但新增压力数据')).toBe(false)
    expect(detectNewInfo('上轮', '无新增缺口')).toBe(false)
    expect(detectNewInfo('本轮变化:无', '本轮变化:无新增挑战')).toBe(false)
    expect(detectNewInfo('复述立场', '复述立场，仍无新增缺口')).toBe(false)
    expect(detectNewInfo('甲', '新增缺口:缺压测数据')).toBe(true)
  })
  it('changeSimilarity:重合度高判复述,新增内容拉低相似度', () => {
    const a = '默认选159611；明确押电网设备且能承受大回撤时才选159326；买前先确认目的和最大跌幅。'
    const b = '默认选159611；明确押电网设备且能承受大回撤时才选159326；买前先确认目的和最大跌幅。'
    expect(changeSimilarity(a, b)).toBe(1)
    expect(changeSimilarity(a, a + '补充：核对两只费率')).toBeLessThan(1)
  })
  it('收敛门:双 agree + 答案一致 + 无高优先未决即收敛,不再卡 hasNewInfo 措辞', () => {
    const b1 = 'agree=true\nanswer=选A\n## 本轮变化\n无新增缺口'
    const c1 = 'agree=true\nanswer=选A\n## 本轮变化\n无新增挑战'
    const r1 = toDebateRound(1, b1, c1, '')
    const gates = evaluateStopGates([r1, toDebateRound(2, b1, c1, b1)], 5)
    expect(gates.agreed).toBe(true)
    expect(gates.answersAligned).toBe(true)
    expect(gates.highPriorityPendingCleared).toBe(true)
    expect(gates.unmet).toEqual([])
    expect(evaluateStopDecision([r1, toDebateRound(2, b1, c1, b1)], 5)).toBe('convergence')
  })
  it('共识需双 agree + 归一化一致', () => {
    expect(isConverged(true, true, '选 A 方案。', '选A方案')).toBe(true)
    expect(isConverged(true, true, '选 A', '选 B')).toBe(false)
  })
  it('开题/交锋 prompt 要求先 framing:主问题 + 判据 + 价值判断', () => {
    const open = buildBuilderPrompt('上 K8s?', [{ id: 'cost', name: '成本', description: 'd' }], 'selection')
    expect(open).toContain('主问题:')
    expect(open).toContain('判据:')
    expect(open).toContain('价值判断:')
    expect(open).toContain('没写清就不许往下铺细节')
    const round = buildBuilderRoundPrompt('上 K8s?', '挑战者原文', 2, 5)
    expect(round).toContain('主问题:/判据:/价值判断:')
    expect(round).toContain('不许悄悄换判据')
    const ch = buildChallengerPrompt('上 K8s?', '建构原文', '', 2, 5)
    expect(ch).toContain('主问题')
    expect(ch).toContain('判据')
    expect(ch).toContain('列为第一条挑战,不许先钻细节')
  })
  it('prompt 不含可被照抄的内嵌括注,且带上轮次与停机信号', () => {
    const open = buildBuilderPrompt('上 K8s?', [{ id: 'cost', name: '成本', description: 'd' }], 'selection')
    expect(open).toContain('agree=false')
    expect(open).not.toContain('(相对上一轮')
    const round = buildBuilderRoundPrompt('上 K8s?', '挑战者原文', 2, 5)
    expect(round).toContain('第 2/5 轮')
    expect(round).toContain('agree=true/false')
    expect(round).toContain('挑战者原文')
    expect(round).not.toContain('(相对上一轮')
    const ch = buildChallengerPrompt('上 K8s?', '建构原文', '', 2, 5)
    expect(ch).toContain('agree=true/false')
    expect(ch).not.toContain('(相对上一轮')
  })
})

describe('stepwise loop', () => {
  const fakeSubagents = (texts: string[]) => {
    let i = 0
    const seen: unknown[] = []
    return {
      seen,
      startActivation: async (spec: unknown) => {
        seen.push(spec)
        return {
          result: Promise.resolve({ output: [{ type: 'text', text: texts[i++] ?? 'x' }], stopReason: 'completed' }),
          dispose: async () => {},
        }
      },
    }
  }
  const parent = { session: { id: 's' } } as never
  const signal = new AbortController().signal
  const makeSession = () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    r.config.auto = resolveAuto([{ type: 'user/message', data: { content: '上 K8s?' } }], '')
    return {
      id: 't', config: r.config, status: 'running' as const, round: -1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
  }
  it('开题→两轮→制图依次推进,round 递增', async () => {
    const s = makeSession()
    // 链路测试不碰防呆:双方回显不同(DEFAULT builder spark vs challenger flash,见 B7)。
    await stepOpen(fakeSubagents(['MODEL:local-proxy/a', 'MODEL:local-proxy/b']) as never, parent, s, signal)
    expect(s.round).toBe(0)
    expect(s.transcript.length).toBe(2)
    await stepRound(fakeSubagents(['b1', 'c1']) as never, parent, s, signal)
    expect(s.round).toBe(1)
    await stepRound(fakeSubagents(['b2', 'c2']) as never, parent, s, signal)
    expect(s.round).toBe(2)
    await expect(stepRound(fakeSubagents(['b3', 'c3']) as never, parent, s, signal)).rejects.toThrow('rounds-exhausted')
    const { mapText } = await stepSynthesize(fakeSubagents(['## 决策摘要\n- 结论:上 K8s\n- 收敛状况:未收敛\n- 关键分歧:无\n- 主要依据:实录\n- 建议下一步:\n  1. 核对\n## 成果地图(五件套)\n1. 视角清单:\n- x\n2. 论证:\n- 主张:x\n3. 依据:\n- 断言:x\n4. 分歧:\n- 无\n5. 缺口:\n- 无']) as never, parent, s, signal)
    expect(mapText).toContain('## 决策摘要')
    expect(mapText).toContain('## 成果地图')
    expect(s.mapText).toContain('## 成果地图')
    expect(sessions).toBeDefined()
  })
  it('配置不同模型但回显一致 → 防呆停机', async () => {
    const s = makeSession()
    s.config.challenger = { provider: 'local-proxy', model: 'other' }
    await expect(stepOpen(fakeSubagents(['MODEL:local-proxy/a', 'MODEL:local-proxy/a']) as never, parent, s, signal)).rejects.toThrow('model-route-ineffective')
  })
  it('one-shot 走 startActivation 新 seam:spec 挂 spawn + caller,无 toolFilter', async () => {
    const s = makeSession()
    const subs = fakeSubagents(['map'])
    await stepSynthesize(subs as never, parent, s, signal)
    const spec = (subs.seen[0] ?? {}) as {
      provider?: unknown; label?: unknown; delivery?: unknown
      parent?: unknown; prompt?: unknown; signal?: unknown; agentOptions?: unknown
    }
    expect(spec.provider).toBe('spawn')
    expect(spec.delivery).toBe('caller')
    expect(typeof spec.label).toBe('string')
    expect(Array.isArray(spec.prompt)).toBe(true)
    expect(spec.parent).toBe(parent)
    expect(spec.signal).toBeDefined()
    expect(spec.agentOptions).toEqual({ provider: 'local-proxy', model: 'free-auto' })
    expect('toolFilter' in spec).toBe(false)
  })
  it('one-shot 非 completed 实报 stopReason,不吞成 aborted', async () => {
    const s = makeSession()
    const subs = {
      startActivation: async () => ({
        result: Promise.resolve({ output: [], stopReason: 'refusal' }),
        dispose: async () => {},
      }),
    }
    await expect(stepSynthesize(subs as never, parent, s, signal)).rejects.toThrow('refusal')
  })
  it('H1 开题角色直通:两侧 label/路由各走各,不再复用 builder', async () => {
    const s = makeSession()
    const prompts: string[] = []
    const routes: unknown[] = []
    const labels: unknown[] = []
    let n = 0
    const subs = {
      startActivation: async (spec: unknown) => {
        const full = spec as { label?: unknown; prompt?: Array<{ text?: unknown }>; agentOptions?: unknown }
        labels.push(full.label)
        const text = full.prompt?.[0]?.text
        if (typeof text === 'string') prompts.push(text)
        routes.push(full.agentOptions)
        // 链路测试不碰防呆:双方回显不同(虽然三角色默认都是 free-auto)。
        const echo = n++ === 0 ? 'MODEL:local-proxy/a' : 'MODEL:local-proxy/b'
        return {
          result: Promise.resolve({ output: [{ type: 'text', text: `${echo}\n## 结论摘要\nA\n## 详细论证\nB\n## 本轮变化\n无\nagree=false\nanswer=A` }], stopReason: 'completed' }),
          dispose: async () => {},
        }
      },
    }
    await stepOpen(subs as never, parent, s, signal)
    expect(prompts.length).toBe(2)
    // 互盲开题:两侧都用建构开题 prompt 铺首轮(挑战者的钢人化从第 1 轮开始,
    // 与 stepOpenResident/stepOpenSingle 同形)——H1 修的是 role/label/路由直通,不是 prompt。
    expect(prompts.every((p) => p.includes('把答案空间铺满'))).toBe(true)
    expect(prompts.some((p) => p.includes('钢人化复述'))).toBe(false)
    // label 各走各的:不再两侧都挂 builder(H1 回归前 label 全是 se-t-builder)。
    expect(labels.some((l) => typeof l === 'string' && (l as string).endsWith('-builder'))).toBe(true)
    expect(labels.some((l) => typeof l === 'string' && (l as string).endsWith('-challenger'))).toBe(true)
    // 三角色默认同一个 free-auto:label/label 仍各走各,路由相同不触发 model-route-ineffective。
    expect(routes).toEqual([
      { provider: 'local-proxy', model: 'free-auto' },
      { provider: 'local-proxy', model: 'free-auto' },
    ])
  })
})

describe('resident relay', () => {
  const signal = new AbortController().signal
  const makeSession = () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    r.config.auto = resolveAuto([{ type: 'user/message', data: { content: '上 K8s?' } }], '')
    return {
      id: 't', config: r.config, status: 'running' as const, round: -1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
  }
  const ev = (type: string, data: unknown) => ({ type, data })
  it('常驻轮次判定:干活久不算卡死,无事件才卡死,硬顶兜底', () => {
    // 一直有进度:即便跑了 18 分钟也不算卡(干活久不是错)。
    expect(turnVerdict(0, 18 * 60 * 1000)).toBe('ok')
    // 4 分钟没有任何新事件 = 卡死。
    expect(turnVerdict(STEP_STALL_MS, 5 * 60 * 1000)).toBe('stalled')
    // 有进度也超 20 分钟 = 硬顶(永不 hang)。
    expect(turnVerdict(0, STEP_HARD_CAP_MS)).toBe('hard-cap')
    // 硬顶优先于卡死判定。
    expect(turnVerdict(STEP_STALL_MS, STEP_HARD_CAP_MS)).toBe('hard-cap')
  })
  it('判定同源:recordRoundAndJudge 记 rounds 并给出停机结论(工具分步与直驱共用)', () => {
    const s = makeSession()
    s.transcript.push({ seq: 1, role: 'builder', round: 0, text: '开题立场 A' })
    s.transcript.push({ seq: 2, role: 'challenger', round: 0, text: '开题挑战 B' })
    const v = recordRoundAndJudge(s, 1, 'agree=true\nanswer=上 K8s\n本轮没有新增缺口', 'agree=true\nanswer=上K8s。\n本轮没有新增观点', 800)
    // S29: 首轮一致只能 framework_aligned，不算收敛
    expect(v).toBe('framework_aligned')
    expect(s.rounds.length).toBe(1)
    expect(s.rounds[0].builderRelayChars).toBe(800)
    expect(s.rounds[0].builderAgree).toBe(true)
    // round 2 needs round 1 transcript entries so hasNewInfo is computed against prior round.
    s.transcript.push({ seq: 3, role: 'builder', round: 1, text: 'agree=true\nanswer=上 K8s\n本轮没有新增缺口' })
    s.transcript.push({ seq: 4, role: 'challenger', round: 1, text: 'agree=true\nanswer=上K8s。\n本轮没有新增观点' })
    const v2 = recordRoundAndJudge(s, 2, 'agree=true\nanswer=上 K8s\n本轮没有新增缺口', 'agree=true\nanswer=上K8s。\n本轮没有新增观点', 300)
    expect(v2).toBe('convergence')
  })
  it('判定同源:显式无新增 → 饱和(不再跑满)', () => {
    const s = makeSession()
    s.transcript.push({ seq: 1, role: 'builder', round: 0, text: '立场 A' })
    s.transcript.push({ seq: 2, role: 'challenger', round: 0, text: '立场 B' })
    const v = recordRoundAndJudge(
      s, 1,
      'agree=false\nanswer=A\n本轮没有新增缺口,也没有让步',
      'agree=false\nanswer=B\n本轮没有新增观点',
      400,
    )
    expect(v).toBe('saturation')
    expect(s.rounds[0].hasNewInfo).toBe(false)
  })
  it('重投判据:只重投 provider error,超时/卡死/空输出/拒绝不重投', () => {
    expect(isRetriableTurnError('resident-builder:error(Internal error: boom)')).toBe(true)
    expect(isRetriableTurnError('resident-challenger:error')).toBe(true)
    expect(isRetriableTurnError('resident-builder:stalled(4min 无新事件,已中止)')).toBe(false)
    expect(isRetriableTurnError('resident-builder:timeout(20min 硬顶,已中止)')).toBe(false)
    expect(isRetriableTurnError('resident-builder:empty-output')).toBe(false)
    expect(isRetriableTurnError('aborted')).toBe(false)
  })
  it('工具调用协议错配:识别为不可重投并附诊断,不再白重试 3 次', () => {
    const raw = "resident-builder:error(No function call found for function call output with call_id 'call_01a2881cf807703bb12485f7b6b5bec2')"
    expect(isToolCallProtocolError(raw)).toBe(true)
    expect(isRetriableTurnError(raw)).toBe(false)
    const annotated = annotateTurnError(raw)
    expect(annotated).toContain(raw)
    expect(annotated).toContain('预压缩拆散')
    expect(annotateTurnError('resident-builder:error(Internal error: boom)')).toBe('resident-builder:error(Internal error: boom)')
  })
  it('停止原因细节:error 取 provider 真因,不吞成 error', () => {
    const ev = (type: string, data: unknown) => ({ type, data })
    expect(epochStopDetail([ev('turn/end', { reason: { kind: 'error', error: { message: 'rate limited', code: 'RATE' } } })])).toBe('rate limited')
    expect(epochStopDetail([ev('turn/end', { reason: { kind: 'error', error: 'boom' } })])).toBe('boom')
    expect(epochStopDetail([ev('turn/end', { reason: { kind: 'completed' } })])).toBe('')
    expect(epochStopDetail([])).toBe('')
  })
  it('交棒结论取最后非空助手消息,流式只作回落', () => {
    const events = [
      ev('assistant/message', { message: { content: [{ type: 'text', text: '第一段' }] }, stream: [] }),
      ev('assistant/message', { message: { content: [{ type: 'text', text: '第二段·终稿' }] }, stream: [] }),
    ]
    expect(extractHandoffConclusion(events as never)).toBe('第二段·终稿')
    const streamed = [ev('assistant/attempt', { stream: [{ type: 'text-chunks', texts: ['流式回落'] }] })]
    expect(extractHandoffConclusion(streamed as never)).toBe('流式回落')
    expect(extractHandoffConclusion([])).toBeNull()
  })
  it('epoch 终端原因映射到 seam 词汇', () => {
    expect(epochStopReason([ev('turn/end', { reason: { kind: 'completed' } })] as never)).toBe('completed')
    expect(epochStopReason([ev('turn/end', { reason: { kind: 'blocked' } })] as never)).toBe('refusal')
    expect(epochStopReason([ev('turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })] as never)).toBe('aborted')
    expect(epochStopReason([])).toBe('error')
  })
  const fakeResident = (texts: string[]) => {
    let log: { type: string; data?: unknown }[] = []
    let i = 0
    const agent = {
      session: {
        id: 'resident',
        snapshotEvents: () => [...log],
      },
      followup: () => {
        const text = texts[i++] ?? 'x'
        log = [
          ...log,
          { type: 'turn/start', data: { turn: 1 } },
          { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] }, stream: [] } },
          { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        ]
      },
      whenIdle: async () => {},
      cancel: () => {},
    }
    return agent
  }
  it('实时流:onStream 收到 turn 内流式累计,结论落盘后调用方可清', async () => {
    // attempt 事件必须在 followup 之后才进来(boundary 之后),与真实现同形;预埋在 boundary 前会被切掉。
    const log: { type: string; data?: unknown }[] = [{ type: 'turn/start', data: { turn: 7 } }]
    const agent = {
      session: { id: 'r', snapshotEvents: () => [...log] },
      followup: () => {
        log.push({ type: 'assistant/attempt', data: { stream: [{ type: 'text-chunks', texts: ['正在写…'] }] } })
      },
      // turn 跑 60ms:轮询 tick(5ms)能跑到,终稿在 idle 前才落。
      whenIdle: () => new Promise<void>((res) => { setTimeout(() => {
        log.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '终稿' }] }, stream: [] } })
        log.push({ type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })
        res()
      }, 60) }),
      cancel: () => {},
    } as never
    const seen: Array<{ kind: string; text: string }> = []
    const out = await driveResidentTurn(agent, 'prompt', 'builder', new AbortController().signal, (p) => { seen.push({ kind: p.kind, text: p.text }) }, { pollMs: 5 })
    expect(out).toBe('终稿')
    // 等待期间至少发布过一次流式预览(含 attempt 增量),与最终结论同源。
    expect(seen.length).toBeGreaterThanOrEqual(1)
    expect(seen.some((p) => p.kind === 'text' && p.text.includes('正在写'))).toBe(true)
  })
  it('工具心跳:文本没出来时报 tool 事件,不碰 data 形状', async () => {
    const ev = (type: string) => ({ type, data: { whatever: { nested: [1, 2, 3] } } })
    // 后缀全是 tool 事件 → 心跳取最后一种。
    expect(heartbeatOf([ev('tool/call'), ev('tool/result'), ev('tool/call'), ev('tool/call')])).toBe('🔧 tool/call ×2')
    // 大小写不敏感,不同 tool 类型切换重计。
    expect(heartbeatOf([ev('TOOL/Call'), ev('turn/end')])).toBe('🔧 TOOL/Call ×1')
    // 无 tool 事件 → null(调用方定显示"思考中"还是空)。
    expect(heartbeatOf([ev('turn/start'), ev('assistant/message')])).toBeNull()
    expect(heartbeatOf([])).toBeNull()
  })
  it('开题→一轮交棒链不断,transcript 结构与 one-shot 同形', async () => {
    const s = makeSession()
    const pair = { builder: fakeResident(['MODEL:local-proxy/a', 'b1']), challenger: fakeResident(['MODEL:local-proxy/b', 'c1']), dispose: async () => {} } as never
    await stepOpenResident(pair, s, signal)
    expect(s.round).toBe(0)
    expect(s.transcript.length).toBe(2)
    const { round } = await stepRoundResident(pair, s, signal)
    expect(round).toBe(1)
    expect(s.transcript.length).toBe(4)
    expect(s.transcript.map((e: { role: string }) => e.role)).toEqual(['builder', 'challenger', 'builder', 'challenger'])
  })
  it('常驻建对:子会话带 subagent 血统(侧边栏隐藏,不堆未分组)', async () => {
    const created: Array<{ sessionId: string; meta?: Record<string, unknown> }> = []
    const fakeAgents = {
      get: () => undefined,
      list: () => [],
      create: async (options: { sessionId: string; meta?: Record<string, unknown> }) => {
        created.push({ sessionId: options.sessionId, meta: options.meta })
        return {
          agent: {
            session: { id: options.sessionId, snapshotEvents: () => [] },
            followup: () => {},
            whenIdle: async () => {},
          },
          dispose: async () => {},
        }
      },
    }
    const parent = { session: { id: 'parent-1', snapshotEvents: () => [] } }
    const pair = await createResidentPair(
      { get: () => undefined } as never,
      fakeAgents as never,
      parent as never,
      'se-x',
      { provider: 'p', model: 'b' },
      { provider: 'p', model: 'c' },
      new AbortController().signal,
      '/tmp/ws',
    )
    await pair.dispose()
    expect(created.map((c) => c.sessionId)).toEqual(['se-x-builder', 'se-x-challenger'])
    for (const c of created) {
      // 子会话血统:origin=subagent 让侧边栏隐藏(parent 目录见 subagentCatalog,不进未分组);
      // isSeeded=false 保证互盲(不继承 parent 历史)。
      expect(c.meta?.origin).toBe('subagent')
      expect(c.meta?.parentSession).toBe('parent-1')
      expect(c.meta?.isSeeded).toBe(false)
      expect(typeof c.meta?.delegationDepth).toBe('number')
    }
  })
  it('常驻一方挂了独立结算,错误带双方状态', async () => {
    const s = makeSession()
    const bad = {
      session: { id: 'bad', snapshotEvents: () => [] },
      followup: () => { throw new Error('resident-builder:refusal') },
      whenIdle: async () => {},
      cancel: () => {},
    }
    const pair = { builder: bad, challenger: fakeResident(['MODEL:local-proxy/a']), dispose: async () => {} } as never
    await expect(stepOpenResident(pair, s, signal)).rejects.toThrow('open-failed: builder=')
  })
})

// 单线分叉(分叉载体 + 串行交替,无互盲)
describe('single thread', () => {
  const signal = new AbortController().signal
  const makeSession = () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    r.config.auto = resolveAuto([{ type: 'user/message', data: { content: '上 K8s?' } }], '')
    return {
      id: 't', config: r.config, status: 'running' as const, round: -1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'single' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
  }
  const ev = (type: string, data: unknown) => ({ type, data })
  it('fork 种子:切源事件前缀 + session/end-seed 标记,inherited 标记带上', () => {
    const src = [ev('user/message', { a: 1 }), ev('assistant/message', { b: 2 }), ev('turn/end', { c: 3 })]
    const seed = buildDebateForkSeed(src as never, 1)
    // 前缀 + end-seed,无开尾 turn 不补 closer。
    expect(seed.length).toBe(3)
    expect(seed[0]).toBe(src[0])
    expect(seed[1]).toBe(src[1])
    expect(seed[2].type).toBe('session/end-seed')
    expect((seed[2].data as { inherited: boolean }).inherited).toBe(true)
  })
  it('fork 种子:开尾 turn 补 forked closer(种子里的开 turn 不能污染新会话首 turn 边界)', () => {
    const src = [
      ev('turn/start', { turn: 3 }),
      ev('assistant/message', { x: 1 }),
    ]
    const seed = buildDebateForkSeed(src as never, 1)
    // 前缀 2 + end-seed + turn/end(forked)。
    expect(seed.length).toBe(4)
    expect(seed[2].type).toBe('session/end-seed')
    expect(seed[3].type).toBe('turn/end')
    expect((seed[3].data as { reason: { kind: string } }).reason.kind).toBe('forked')
    // 已闭合的 turn 不补 closer。
    const closed = [ev('turn/start', { turn: 1 }), ev('turn/end', { turn: 1, reason: { kind: 'completed' } })]
    expect(buildDebateForkSeed(closed as never, 1).length).toBe(3)
  })
  it('单线创建:分叉带种子 + parentSession 血统 + isSeeded=true(继承上下文,非互盲)', async () => {
    const created: Array<{ sessionId: string; meta?: Record<string, unknown>; seed?: unknown[]; inheritedEventCount?: number; agentOptions?: unknown }> = []
    const fakeAgents = {
      get: () => undefined,
      list: () => [],
      create: async (options: { sessionId: string; meta?: Record<string, unknown>; seed?: unknown[]; inheritedEventCount?: number; agentOptions?: unknown }) => {
        created.push({ sessionId: options.sessionId, meta: options.meta, seed: options.seed, inheritedEventCount: options.inheritedEventCount, agentOptions: options.agentOptions })
        return {
          agent: {
            session: { id: options.sessionId, snapshotEvents: () => [] },
            followup: () => {},
            whenIdle: async () => {},
          },
          dispose: async () => {},
        }
      },
    }
    const parent = { session: { id: 'parent-1', snapshotEvents: () => [{ type: 'user/message', data: {} }] } }
    const fakeCtx = {
      get: (name: string) => name === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'p', model: 'm-parent' }) }
        : undefined,
    }
    const line = await createSingleThread(
      fakeCtx as never,
      fakeAgents as never,
      parent as never,
      'se-x',
      new AbortController().signal,
      '/tmp/ws',
    )
    await line.dispose()
    expect(created.length).toBe(1)
    expect(created[0].sessionId).toBe('se-x-single')
    // 分叉血统:parentSession 指向发起会话,isSeeded=true 继承上下文(无互盲);
    // origin=subagent(与常驻对齐):侧边栏归进 subagentCatalog,不堆"同名未分组会话"。
    expect(created[0].meta?.parentSession).toBe('parent-1')
    expect(created[0].meta?.isSeeded).toBe(true)
    expect(created[0].meta?.origin).toBe('subagent')
    // 种子透传:源事件前缀 + end-seed,inheritedEventCount 对齐。
    expect(Array.isArray(created[0].seed)).toBe(true)
    expect((created[0].seed as unknown[]).length).toBe(2)
    expect(created[0].inheritedEventCount).toBe(1)
    // 模型锁定:单线是单模型双角色,分叉跑发起会话当前模型。
    expect(created[0].agentOptions).toEqual({ provider: 'p', model: 'm-parent' })
    // 载体直接给 ResidentAgent(不再经 SingleThread 中转,drive 直调不崩)。
    expect(line.agent.session.id).toBe('se-x-single')
  })
  it('开题→一轮串行交替,transcript 结构与常驻同形', async () => {
    const s = makeSession()
    let log: { type: string; data?: unknown }[] = []
    let i = 0
    const texts = ['开题立场 A', '开题挑战 B(见建构原文)', 'b1', 'c1']
    const agent = {
      session: { id: 'single', snapshotEvents: () => [...log] },
      followup: () => {
        const text = texts[i++] ?? 'x'
        log = [
          ...log,
          { type: 'turn/start', data: { turn: 1 } },
          { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] }, stream: [] } },
          { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        ]
      },
      whenIdle: async () => {},
      cancel: () => {},
    }
    const line = { sessionId: 'single', agent, dispose: async () => {} } as never
    // 同一 agent 连续 drive 两段:driveResidentTurn 用 suffix 切分,天然有序。
    const { round } = await (async () => {
      await stepOpenSingle(line, s, signal)
      return stepRoundSingle(line, s, signal)
    })()
    expect(round).toBe(1)
    expect(s.transcript.length).toBe(4)
    expect(s.transcript.map((e: { role: string }) => e.role)).toEqual(['builder', 'challenger', 'builder', 'challenger'])
  })
})

// v4 焦点账本 + 收敛/停滞判据 + 收尾陈述(实测 2026-10 跑局:10 轮全 hasNewInfo=true,饱和成死代码)
describe('v4 pending ledger', () => {
  const mkRound = (over: Partial<DebateRound> = {}): DebateRound => ({
    round: 1, builderAnswer: 'a', builderAgree: false,
    challengerAnswer: 'b', challengerAgree: false, hasNewInfo: true, builderRelayChars: 0,
    protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null,
    quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
    ...over,
  })

  it('parsePendingItems:分号/顿号/竖线都分隔,编号前缀剥掉', () => {
    expect(parsePendingItems('待决清单=载体需补第四类;C_new 阈值不得借用旧口径'))
      .toEqual(['载体需补第四类', 'C_new 阈值不得借用旧口径'])
    expect(parsePendingItems('待决清单: 1) 甲、2) 乙')).toEqual(['甲', '乙'])
    expect(parsePendingItems('待决清单=甲|乙')).toEqual(['甲', '乙'])
  })

  it('parsePendingItems:清零与未提供必须区分', () => {
    // 明确清零 → [](可以收敛)
    expect(parsePendingItems('待决清单=无')).toEqual([])
    expect(parsePendingItems('待决清单=0')).toEqual([])
    expect(parsePendingItems('待决清单=')).toEqual([])
    // 没这一行 → null(回落旧行为,不能当成"谈完了")
    expect(parsePendingItems('agree=false\nanswer=上 K8s')).toBeNull()
  })

  it('parsePendingItems:条数与单条长度都封顶', () => {
    const many = Array.from({ length: 20 }, (_, i) => `条件${i}`).join(';')
    expect(parsePendingItems(`待决清单=${many}`)?.length).toBe(PENDING_MAX_ITEMS)
    const long = parsePendingItems(`待决清单=${'长'.repeat(200)}`)
    expect(long?.[0].length).toBe(60)
  })

  it('parsePendingItems:超长截断不断词——回退到 60 字内最后一个空白/标点', () => {
    // 中文:逗号在 50 处,硬切 60 会劈开后半句,应回退到逗号前。
    const zh = `${'字'.repeat(50)}，${'字'.repeat(50)}`
    const rzh = parsePendingItems(`待决清单=${zh}`)
    expect(rzh?.[0].length).toBe(50)
    expect(rzh?.[0]).toBe('字'.repeat(50))
    // ASCII:空格分隔的词,截断后不能留半个词也不能留尾空格。
    const en = `${'word '.repeat(30)}tail`
    const ren = parsePendingItems(`待决清单=${en}`)
    expect(ren?.[0].length).toBeLessThan(60)
    expect(ren?.[0].endsWith('word')).toBe(true)
    // 无边界可退(如纯单字重复) → 仍硬切 60(老行为不变)。
    const hard = parsePendingItems(`待决清单=${'长'.repeat(200)}`)
    expect(hard?.[0].length).toBe(60)
    // 60 字内不断:短条原样。
    expect(parsePendingItems('待决清单=短条件')).toEqual(['短条件'])
  })

  it('pendingStalled:连续两轮清单逐条相同才算停滞(顺序无关)', () => {
    const a = mkRound({ round: 1, pendingItems: ['载体需补第四类', 'C_new 阈值'] })
    const b = mkRound({ round: 2, pendingItems: ['C_new 阈值', '载体需补第四类'] })
    expect(pendingStalled([a, b])).toBe(true)
    // 清单变了 → 还在推进,不停
    expect(pendingStalled([a, mkRound({ round: 2, pendingItems: ['只有一条'] })])).toBe(false)
    // 清零 → 不算停滞(该走收敛判定)
    expect(pendingStalled([a, mkRound({ round: 2, pendingItems: [] })])).toBe(false)
    // 没提供 → 不算停滞(没有账本不能当作谈不动)
    expect(pendingStalled([a, mkRound({ round: 2, pendingItems: null })])).toBe(false)
    expect(pendingStalled([a])).toBe(false)
  })

  it('isSaturated 收纳焦点停滞(不再只靠信号词)', () => {
    const frozen = ['甲条件', '乙条件']
    const r1 = mkRound({ round: 1, hasNewInfo: true, pendingItems: frozen })
    const r2 = mkRound({ round: 2, hasNewInfo: true, pendingItems: frozen })
    expect(isSaturated([r1, r2])).toBe(true)
    // 清单在收敛 → 不饱和
    expect(isSaturated([r1, mkRound({ round: 2, hasNewInfo: true, pendingItems: ['只剩甲条件'] })])).toBe(false)
  })

  it('normalizePending 忽略空白标点与排序', () => {
    expect(normalizePending(['C_new 阈值', ' 载体 需补 '])).toEqual(normalizePending(['载体需补', 'C_new阈值']))
  })

  it('formatPendingFocus:空清单不加约束,非空给编号与只谈清单的规则', () => {
    expect(formatPendingFocus([])).toBe('')
    const f = formatPendingFocus(['甲', '乙'])
    expect(f).toContain('1. 甲')
    expect(f).toContain('2. 乙')
    expect(f).toContain('只处理清单内条目')
    expect(f).toContain('不得重开清单外已结事项')
  })

  it('formatPendingFocus:已接受的判据定义进焦点块,换尺重算即违规', () => {
    // 线上实测:R16 定死"横连贯=结构尺",R19 建构者换时间尺重算,同一格子四轮换三种含义。
    // 已接受的定义必须原样带进下一轮 prompt,挑战者只能挑战"尺子本身错了"(给反例),不能悄悄换尺子。
    const f = formatPendingFocus(['横连贯按结构尺算'], ['横连贯=跨会话可读同一意图验收且具权威源'])
    expect(f).toContain('已接受判据')
    expect(f).toContain('横连贯=跨会话可读同一意图验收且具权威源')
    expect(f).toMatch(/换尺.*重算|违反/)
    // 没给定判据 → 老行为,不硬编。
    expect(formatPendingFocus(['甲'])).not.toContain('已接受判据')
    // 空清单不断锁:收尾轮清单空了,判据还在,照样锁。
    const locked = formatPendingFocus([], ['横连贯=结构尺'])
    expect(locked).toContain('已接受判据')
    expect(locked).not.toContain('待决清单')
    // 双空 → 老行为,不硬编。
    expect(formatPendingFocus([])).toBe('')
  })

  it('议题循环停机:清单长期不空且答案长期不动,提前收尾', () => {
    // 线上实测:R15-R20 清单始终 1~2 条(且在变,不是停滞)、答案面不动,全在"横连贯"一格里打转,值得停。
    // 纯字面判据,不做语义判断:同一格子的四种说法首词全不一样,首词重合不可靠。
    const topic = (round: number, pending: string[]): DebateRound => mkRound({ round, hasNewInfo: true, pendingItems: pending, builderAnswer: 'F-s/F-w 等效', challengerAnswer: 'F-s/F-w 等效' })
    const rounds = [
      topic(1, ['补横连贯的单一定义并据此重算']),
      topic(2, ['补权威意图源的可操作检验']),
      topic(3, ['补锁的成本入分']),
      topic(4, ['补成本与横连贯分列']),
    ]
    expect(isTopicLoop(rounds)).toBe(true)
    // 静止清单是停滞不是循环 → 不判(归 pendingStalled 管,调用方 isSaturated 里先查停滞)。
    expect(isTopicLoop([
      topic(1, ['同清单']),
      topic(2, ['同清单']),
      topic(3, ['同清单']),
      topic(4, ['同清单']),
    ])).toBe(false)
    // 答案在变 → 还在推进,不停。
    expect(isTopicLoop([
      ...rounds.slice(0, 3),
      mkRound({ round: 4, hasNewInfo: true, pendingItems: ['补成本与横连贯分列'], builderAnswer: '新答案', challengerAnswer: '新答案' }),
    ])).toBe(false)
    // 清单空了 → 快收敛了,不算绕圈。
    expect(isTopicLoop([
      topic(1, ['补甲']),
      topic(2, ['补乙']),
      topic(3, ['补丙']),
      mkRound({ round: 4, hasNewInfo: true, pendingItems: [], builderAnswer: 'F-s/F-w 等效', challengerAnswer: 'F-s/F-w 等效' }),
    ])).toBe(false)
    // 轮数不够 → 不判。
    expect(isTopicLoop([topic(1, ['补甲'] as string[])])).toBe(false)
  })

  it('isSaturated 收纳议题循环(清单在变但在绕圈)', () => {
    const topic = (round: number, pending: string[]): DebateRound => mkRound({ round, hasNewInfo: true, pendingItems: pending, builderAnswer: '同答案', challengerAnswer: '同答案' })
    const rounds = [
      topic(1, ['补甲']),
      topic(2, ['补乙']),
      topic(3, ['补丙']),
      topic(4, ['补丁']),
    ]
    expect(isSaturated(rounds)).toBe(true)
  })

  it('跑满细分:一方已接受则结论可用,不说"谈崩"', () => {
    // 线上实测:R20 建构者 agree=true、挑战者只剩记账分歧,F-s/F-w 等效已接受,结论可用。
    const mk = (over: Partial<DebateRound> = {}): DebateRound => ({
      round: 20, builderAnswer: 'a', builderAgree: true,
      challengerAnswer: 'a', challengerAgree: false, hasNewInfo: true, builderRelayChars: 0,
      protoVersion: STOP_PROTOCOL_VERSION, pendingItems: ['补成本与横连贯分列'],
      quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
      ...over,
    })
    const s = buildFallbackSummary('哪种架构适合并行?', [mk()], 'maxRounds', 20)
    expect(s).toMatch(/一方接受|基本可用|结论.*可用|记账/)
    expect(s).not.toMatch(/谈崩|未形成明确答案/)
    // "基本可用"后不再跟"双方最终答案不一致"(归一化一致,跟一句不一致自相矛盾)。
    expect(s).not.toMatch(/双方最终答案不一致/)
    // 谁接受写谁的原文:仅挑战者接受且原文不同时,不写建构方的。
    const cOnly = buildFallbackSummary('问?', [mk({ builderAnswer: '甲 方案 A', builderAgree: false, challengerAnswer: '甲方案A', challengerAgree: true })], 'maxRounds', 20)
    expect(cOnly).toContain('挑战方已接受')
    expect(cOnly).toContain('甲方案A')
    expect(cOnly).not.toContain('甲 方案 A')
  })

  it('isOneSidedAccept:与兜底/进度同源,双agree不算单方', () => {
    const mk = (over: Partial<DebateRound> = {}): DebateRound => ({
      round: 1, builderAnswer: 'a', builderAgree: true,
      challengerAnswer: 'a', challengerAgree: false, hasNewInfo: true, builderRelayChars: 0,
      protoVersion: STOP_PROTOCOL_VERSION, pendingItems: ['x'],
      quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
      ...over,
    })
    expect(isOneSidedAccept([mk()], 'maxRounds')).toBe(true)
    // 双 agree 是 converged,不是单方接受。
    expect(isOneSidedAccept([mk({ challengerAgree: true })], 'maxRounds')).toBe(false)
    // 答案不一致 → 谈崩,不是记账分歧。
    expect(isOneSidedAccept([mk({ challengerAnswer: 'b', challengerAgree: false })], 'maxRounds')).toBe(false)
    // 非跑满 → 不判。
    expect(isOneSidedAccept([mk()], 'saturation')).toBe(false)
  })

  it('changesOf:只取「本轮变化」段,整篇信号词不再污染判定', () => {
    const text = '## 结论摘要\n这里提到缺口和补充\n## 详细论证\n又一处新增\n## 本轮变化\n无'
    expect(changesOf(text)).toBe('无')
    // 端到端:正文满篇"缺口/补充",但变化段写"无" → 判定无新增(旧口径会永远 true)
    const long = `## 结论摘要\n结论\n## 详细论证\n${'缺口与补充和新增。'.repeat(200)}\n## 本轮变化\n无\nagree=false\nanswer=x`
    const rec = toDebateRound(2, long, long, long)
    expect(rec.hasNewInfo).toBe(false)
  })

  it('toDebateRound 带上挑战者未决清单', () => {
    const rec = toDebateRound(2, 'agree=false\nanswer=甲', 'agree=false\nanswer=乙\n待决清单=丙;丁', '旧')
    expect(rec.pendingItems).toEqual(['丙', '丁'])
    expect(rec.protoVersion).toBe(STOP_PROTOCOL_VERSION)
  })

  it('toDebateRound:给了 exists 就验指针,不给就记 null(不验不猜)', () => {
    const b = 'agree=false\nanswer=甲\n见 `live/run_live.py:162`。'
    const c = 'agree=false\nanswer=乙\n另见 `docs/missing.md`。'
    const withFn = toDebateRound(1, b, c, '旧', 0, (p) => p === 'live/run_live.py')
    expect(withFn.pointerAudit?.total).toBe(2)
    expect(withFn.pointerAudit?.hit).toBe(1)
    expect(withFn.pointerAudit?.missing).toEqual(['docs/missing.md'])
    const withoutFn = toDebateRound(1, b, c, '旧')
    expect(withoutFn.pointerAudit).toBeNull()
  })

  it('extractPointers:只抽文件型指针,行号/行尾标点剥掉,节引用不抽', () => {
    const text = [
      'Evt5 由 `live/run_live.py:162-172` 触发,见 `docs/spec.md §Solution`。',
      '[事实,docs/architecture.toml] 托管产物须申报;',
      '[事实,spec §Solution] 快照只读副本;',
      'tickets/02:8 与其 :14 仍写"上月+当月",`archive/YYYY-MM.zip` 的触发点要改。',
      '裸词 run_live.py 不算(无路径,无法定位)。',
    ].join('\n')
    const ps = extractPointers(text)
    // live/run_live.py(含行号剥掉) / docs/spec.md / docs/architecture.toml / tickets/02 / archive/YYYY-MM.zip
    expect(ps).toContain('live/run_live.py')
    expect(ps).toContain('docs/spec.md')
    expect(ps).toContain('docs/architecture.toml')
    expect(ps).toContain('tickets/02')
    expect(ps).toContain('archive/YYYY-MM.zip')
    // spec §Solution 这种节引用无法定位 → 不抽,不算缺失。
    expect(ps.every((p) => !p.startsWith('spec '))).toBe(true)
    expect(ps.some((p) => p.includes(':'))).toBe(false)
    // 去重。
    expect(ps.length).toBe(new Set(ps).size)
  })

  it('auditPointers:存在性只审计不 gate,无指针返回 null', () => {
    // 命中/缺失二分(节引用根本不进抽取)。
    const a = auditPointers('见 `live/run_live.py:162` 与 `docs/missing.md`,另 [事实,spec §Solution] 快照只读。', (p) => p === 'live/run_live.py')
    expect(a?.total).toBe(2)
    expect(a?.hit).toBe(1)
    expect(a?.missing).toEqual(['docs/missing.md'])
    expect(a?.unverified).toEqual([])
    expect(a?.hitRate).toBe(0.5)
    // exists 抛错 = 验不了,进 unverified(验不了 ≠ 不存在,不进 missing)。
    const u = auditPointers('见 `live/a.py`。', () => { throw new Error('no-fs') })
    expect(u?.missing).toEqual([])
    expect(u?.unverified).toEqual(['live/a.py'])
    expect(u?.hitRate).toBe(0)
    // 无文件型指针 → null(与"引用 0 行"区分开,跟 quoteAudit.hitRate=null 同一哲学)。
    expect(auditPointers('没有指针,只有 [事实,spec §Solution] 节引用。', () => true)).toBeNull()
    expect(auditPointers('', () => true)).toBeNull()
  })

  it('extractPointers:纯文本裸路径与前导点路径也抽,行尾标点剥掉', () => {
    const ps = extractPointers('详见 docs/foo.md,另有 .data_live/snap.json 未采样;相对 ./x/y.txt 可读。')
    expect(ps).toContain('docs/foo.md')
    expect(ps).toContain('.data_live/snap.json')
    expect(ps).toContain('./x/y.txt')
    // "a/b"这种无扩展名的措辞不当路径。
    expect(extractPointers('甲乙 a/b 丙丁')).toEqual([])
  })

  it('parseGaps:只认缺口行,[缺失]整行与缺失/无实测/无采样短语都抓', () => {
    const text = [
      '## 详细论证',
      '8.[缺失] 单日live_state体积、journal日均行数/字节、.data_live总量:文件不在工作区,无实测。',
      '最关键缺失:三处体积无实测——live_state单日大小、journal月增速。',
      '资源三项体积无采样,标缺失(文件不在工作区)。',
      '## 本轮变化',
      '新缺口:体积三项仍缺du采样,T01前需补。',
    ].join('\n')
    const gs = parseGaps(text)
    // 同一缺口的不同说法归一后去重,条数≤行数。
    expect(gs.length).toBeGreaterThan(0)
    expect(gs.length).toBeLessThanOrEqual(4)
    expect(gs.every((g) => g.length > 0)).toBe(true)
    // 非缺口行不抓。
    expect(parseGaps('## 结论摘要\n主张并列,不收敛。')).toEqual([])
    expect(parseGaps('')).toEqual([])
  })

  it('gapAge:同一缺口存活了几轮进审计,中途补上即止', () => {
    // 缺口 g1 只在 R1 出现 → 存活 1 轮;g2 在 R2/R3 → 存活 2 轮。
    const ages = gapAge([
      { round: 1, gaps: ['体积无实测'] },
      { round: 2, gaps: ['体积无实测', 'manifest样例缺失'] },
      { round: 3, gaps: ['manifest样例缺失'] },
    ])
    expect(ages).toEqual([
      { gap: '体积无实测', firstRound: 1, lastRound: 2, age: 2 },
      { gap: 'manifest样例缺失', firstRound: 2, lastRound: 3, age: 2 },
    ])
  })

  it('缺「本轮变化」段时回落整篇比对(旧格式不破)', () => {
    const rec = toDebateRound(2, 'agree=true\nanswer=上 K8s', 'agree=true\nanswer=上K8s。', '旧文本')
    expect(rec.hasNewInfo).toBe(true)
  })

  it('H3 结构门:齐全三段记 null,缺段记名(只审计不 gate)', () => {
    const full = '## 结论摘要\n立场\n## 详细论证\n论证\n## 本轮变化\n无'
    expect(missingSections(full)).toEqual([])
    // 旧局 se-mvtbip75-1 R2 builder 脏输出:15 字,无三段。
    expect(missingSections('三条待决逐条有实测依据，成文。')).toEqual(['结论摘要', '详细论证', '本轮变化'])
    expect(missingSections('## 结论摘要\n立场')).toEqual(['详细论证', '本轮变化'])
    const rec = toDebateRound(2, '三条待决逐条有实测依据，成文。', `${full}\nagree=false\nanswer=乙`, '旧文本')
    expect(rec.malformedSides).toEqual({ builder: ['结论摘要', '详细论证', '本轮变化'], challenger: [] })
    const clean = toDebateRound(2, full, full, '旧文本')
    expect(clean.malformedSides).toBeNull()
  })

  it('镜像噪声:对话区直播前缀一律可识别,不污染下一局问题', () => {
    // onSide 标题带 **(如 **交锋第 1/5 轮·建构方(单线)**):^交锋第 认不出,必须另列。
    for (const t of [
      '⚔ 辩论开始:「问」(建构 a vs 挑战 b)',
      '**交锋第 1/5 轮·建构方(单线)**\n摘要',
      '**建构者开题(先到先播)**\n摘要',
      '✅ 共识收敛:第 1 轮',
      '🛑 焦点停滞:第 2 轮',
      '📄 结论文档已存:`x.md`',
      '⚠️ 制图员失败(boom)',
      '⚠ 单线分叉与常驻建对均失败',
      '⏳ 建构者开写中(单线)…',
    ]) {
      expect(isMirrorNoise(t)).toBe(true)
    }
    expect(isMirrorNoise('主库延迟高怎么办')).toBe(false)
    // 噪声口径与背景提取同源:镜像进背景包会被过滤。
    const ctx = extractSessionContext([
      { type: 'user/message', data: { content: '主库延迟高怎么办' } },
      { type: 'user/message', data: { content: '**交锋第 1/5 轮·建构方(单线)**\n摘要' } },
    ])
    expect(ctx).toContain('主库延迟高')
    expect(ctx).not.toContain('交锋第')
  })
})

describe('v4 decision summary', () => {
  const mkRound = (over: Partial<DebateRound> = {}): DebateRound => ({
    round: 1, builderAnswer: '甲', builderAgree: false,
    challengerAnswer: '乙', challengerAgree: false, hasNewInfo: true, builderRelayChars: 0,
    protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null,
    quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
    ...over,
  })

  it('制图 prompt 要求先出决策摘要再出五件套', () => {
    const p = buildSynthesizerPrompt('上不上 K8s?', '实录')
    expect(p).toContain(`## ${DECISION_SECTION}`)
    // 比段标题的顺序(角色描述里也出现了"成果地图"四个字,不能拿裸词比)。
    expect(p.indexOf(`## ${DECISION_SECTION}`)).toBeLessThan(p.indexOf('## 成果地图'))
    expect(p).toContain('建议下一步')
  })

  it('extractDecisionSummary / stripDecisionSummary 各取所需', () => {
    const t = `## ${DECISION_SECTION}\n- 结论:上。\n\n## 成果地图\n1. 视角清单\n- 甲`
    expect(extractDecisionSummary(t)).toBe('- 结论:上。')
    expect(stripDecisionSummary(t)).toBe('## 成果地图\n1. 视角清单\n- 甲')
    expect(extractDecisionSummary('没有这一段')).toBe('')
  })

  it('兜底收尾:收敛时说清收敛并给下一步', () => {
    const r = [mkRound({ round: 1, builderAgree: true, challengerAgree: true, builderAnswer: '上 K8s', challengerAnswer: '上 K8s' })]
    const s = buildFallbackSummary('上不上 K8s?', r, 'convergence')
    expect(s).toContain('## 决策摘要')
    expect(s).toContain('上 K8s')
    expect(s).toContain('共识收敛')
    expect(s).toContain('建议下一步')
    expect(s).not.toContain('未决清单')
  })

  it('兜底收尾:未收敛时给双方立场 + 未决清单', () => {
    const r = [
      mkRound({ round: 1, builderAnswer: '甲', challengerAnswer: '乙' }),
      mkRound({ round: 2, builderAnswer: '甲', challengerAnswer: '乙', pendingItems: ['查清峰值口径'] }),
    ]
    const s = buildFallbackSummary('选甲还是乙?', r, 'saturation')
    expect(s).toContain('未收敛')
    expect(s).toContain('甲')
    expect(s).toContain('焦点停滞')
    expect(s).toContain('未决清单(1 条):查清峰值口径')
    expect(s).toContain('落成待办')
  })

  it('兜底收尾:空轮次不炸', () => {
    const s = buildFallbackSummary('问题', [], null)
    expect(s).toContain('## 决策摘要')
    expect(s).toContain('未形成明确答案')
  })

  it('兜底收尾:收敛但缺口仍存活 → 加"未覆盖"声明,不拦停机', () => {
    const conv = (n: number) => mkRound({
      round: n, builderAgree: true, challengerAgree: true,
      builderAnswer: '上 K8s', challengerAnswer: '上 K8s',
    })
    const s = buildFallbackSummary('上不上 K8s?', [conv(1), conv(2)], 'convergence', 5, [
      { gap: '体积三项无采样', firstRound: 1, lastRound: 2, age: 2 },
    ])
    expect(s).toContain('共识收敛')
    expect(s).toContain('未覆盖')
    expect(s).toContain('体积三项无采样')
    expect(s).toContain('存活 2 轮')
    // 没给 gapSpans → 不写,不猜。
    const plain = buildFallbackSummary('上不上 K8s?', [conv(1), conv(2)], 'convergence', 5)
    expect(plain).not.toContain('未覆盖')
  })

  it('兜底收尾:指针审计只报数(命中 x/y),缺了也不 gate', () => {
    const r = mkRound({
      round: 1, builderAgree: true, challengerAgree: true,
      builderAnswer: '上 K8s', challengerAnswer: '上 K8s',
      pointerAudit: { total: 2, hit: 1, missing: ['docs/missing.md'], unverified: [], hitRate: 0.5 },
    })
    const s = buildFallbackSummary('上不上 K8s?', [r], 'convergence', 5)
    expect(s).toContain('出处核验')
    expect(s).toContain('命中 1 条')
    expect(s).toContain('未命中 1 条')
    expect(s).toContain('docs/missing.md')
    // 验不了的轮单独报数,不进 missing。
    const u = mkRound({
      round: 1, pointerAudit: { total: 1, hit: 0, missing: [], unverified: ['live/a.py'], hitRate: 0 },
    })
    const su = buildFallbackSummary('问?', [u], 'maxRounds', 5)
    expect(su).toContain('验不了 1 条')
    expect(su).not.toContain('未命中: ')
    // 老局(字段缺失) → 不写这行,不猜。
    const old = buildFallbackSummary('上不上 K8s?', [mkRound({ round: 1 })], 'convergence', 5)
    expect(old).not.toContain('出处核验')
  })

  it('convergedAtCap:只有"上限轮 + 真收敛"才算压线,不是提前收敛', () => {
    const last = (n: number) => mkRound({
      round: n, builderAgree: true, challengerAgree: true,
      builderAnswer: '上 K8s', challengerAnswer: '上 K8s',
    })
    const prev = (n: number) => mkRound({ round: n })
    // 5 轮上限、第 5 轮收敛 → 压线。
    expect(convergedAtCap('convergence', [prev(1), prev(2), prev(3), prev(4), last(5)], 5)).toBe(true)
    // 10 轮上限、第 10 轮收敛 → 压线。
    const ten = Array.from({ length: 9 }, (_, i) => prev(i + 1)); ten.push(last(10))
    expect(convergedAtCap('convergence', ten, 10)).toBe(true)
    // 第 3 轮就收敛(上限 5) → 提前收敛,不是压线。
    expect(convergedAtCap('convergence', [prev(1), prev(2), last(3)], 5)).toBe(false)
    // 最后一轮没收敛 → 不是压线(这是 maxRounds 跑满,走别的分支)。
    expect(convergedAtCap('convergence', [prev(1), prev(2), prev(3), prev(4), prev(5)], 5)).toBe(false)
    // 停机原因不是 convergence → 不是压线(上限是上限,别蹭共识的说法)。
    expect(convergedAtCap('saturation', [prev(1), last(2)], 2)).toBe(false)
    expect(convergedAtCap('maxRounds', [prev(1), last(2)], 2)).toBe(false)
    expect(convergedAtCap(null, [prev(1), last(2)], 2)).toBe(false)
    // 上限 1:只有一轮可谈,没有"提前 vs 压线"之分,不标。
    expect(convergedAtCap('convergence', [last(1)], 1)).toBe(false)
  })

  it('兜底收尾:压线共识明说"上限",并给加轮复验的建议', () => {
    const conv = (n: number) => mkRound({
      round: n, builderAgree: true, challengerAgree: true,
      builderAnswer: '上 K8s', challengerAnswer: '上 K8s',
    })
    const s = buildFallbackSummary('上不上 K8s?', [conv(1), conv(2), conv(3), conv(4), conv(5)], 'convergence', 5)
    expect(s).toContain('上限 5 轮')
    expect(s).toContain('压线')
    expect(s).toContain('加 1~2 轮')
    expect(s).not.toContain('共识收敛\n')
    // 同样 5 轮,但第 3 轮就收敛(给了上限 5) → 提前收敛,不标压线。
    const early = buildFallbackSummary('上不上 K8s?', [conv(1), conv(2), conv(3)], 'convergence', 5)
    expect(early).toContain('共识收敛')
    expect(early).not.toContain('压线')
    // 没给上限 → 老行为,不猜(猜上限=轮数会把提前收敛误标成撞线)。
    const unknown = buildFallbackSummary('上不上 K8s?', [conv(1), conv(2), conv(3), conv(4), conv(5)], 'convergence')
    expect(unknown).toContain('共识收敛')
    expect(unknown).not.toContain('压线')
  })
})

describe('S14 结论答题化', () => {
  it('制图 prompt:按题型给答案形状(selection 选方案/tradeoff 条件式/review  verdict/causal 机制)', () => {
    const sel = buildSynthesizerPrompt('选甲还是乙?', '实录', 'selection')
    expect(sel).toMatch(/推荐|选/)
    const trade = buildSynthesizerPrompt('A 还是 B,代价如何权衡?', '实录', 'tradeoff')
    expect(trade).toMatch(/条件|若.*则|优先/)
    const review = buildSynthesizerPrompt('这版设计满足需求吗?', '实录', 'review')
    expect(review).toMatch(/达标|满足|缺/)
    const causal = buildSynthesizerPrompt('为什么这轮慢?', '实录', 'causal')
    expect(causal).toMatch(/机制|链条|原因/)
  })

  it('制图 prompt:结论只答原问题,收敛状况另起一行(过程不许塞进第一句)', () => {
    const p = buildSynthesizerPrompt('选甲还是乙?', '实录', 'selection')
    // 结论行只答原问题,战况(是否收敛)归"收敛状况"行,不许合并。
    expect(p).toMatch(/结论.*只答原问题|只答原问题.*结论/)
    expect(p).toMatch(/收敛状况/)
    expect(p).not.toMatch(/结论:一句话回答原问题;双方是否收敛/)
    // 过程刻度(排什么/不排/轮数/口径)不许进结论,归依据节当边界声明。
    expect(p).toMatch(/过程限定|排什么|依据.*边界|边界声明/)
  })

  it('answer= 定义收窄:普通读者一句话答原问题;只有选择题才写可执行选择', () => {
    const b = buildBuilderPrompt('选甲还是乙?', [], 'selection')
    expect(b).toMatch(/用户现在就要动手|选什么|可执行/)
    const review = buildBuilderPrompt('这版设计满足需求吗?', [], 'review')
    // 评审题不强求"选",只要求普通读者能读懂的一句话回答。
    expect(review).toMatch(/普通读者|一句话.*回答/)
    expect(review).not.toMatch(/用户现在就要动手/)
    const r = buildBuilderRoundPrompt('为什么这轮慢?', '挑战输出', 2, 5)
    expect(r).toMatch(/普通读者|一句话.*回答/)
  })

  it('renderTranscriptForSynthesizer:去 host 协议行,留论证;answer 标成立场', () => {
    const entries: TranscriptEntry[] = [{
      seq: 1, role: 'builder', round: 1,
      text: '## 结论摘要\n立场甲\n\n## 详细论证\n因为甲\n\nagree=false\nanswer=甲\n待决清单=补依据\nMODEL:local-proxy/x',
    }]
    const out = renderTranscriptForSynthesizer(entries)
    // host 协议行去掉(制图员读运行日志才会总结过程)。
    expect(out).not.toMatch(/agree=|待决清单=|MODEL:/)
    // 论证正文保留。
    expect(out).toContain('立场甲')
    expect(out).toContain('因为甲')
    // answer 立场保留并标明身份(分歧节还要"各自最后站哪")。
    expect(out).toMatch(/立场|答案/)
  })

  it('兜底收尾:收敛/单方接受给可执行说法,未收敛只列立场不推荐', () => {
    const conv: DebateRound = {
      round: 1, builderAnswer: '上 K8s', builderAgree: true,
      challengerAnswer: '上 K8s', challengerAgree: true, hasNewInfo: true, builderRelayChars: 0,
      protoVersion: STOP_PROTOCOL_VERSION, pendingItems: null,
      quoteAudit: { quotableLines: 0, quotedLines: 0, hitLines: [], hitRate: null },
    }
    const s = buildFallbackSummary('上不上 K8s?', [conv], 'convergence', 5)
    // 收敛 → 可执行说法(照此选)。
    expect(s).toMatch(/照此|可执行|建议/)
    const split = buildFallbackSummary('选甲还是乙?', [{
      ...conv, builderAnswer: '甲', challengerAnswer: '乙',
      builderAgree: false, challengerAgree: false,
    }], 'saturation')
    // 未收敛 → 列双方立场,不许出现推荐口吻("推荐"指"建议选谁",下一步的"重开一局/再辩"是动作,不算推荐)。
    expect(split).toContain('未收敛')
    expect(split).toContain('甲')
    expect(split).toContain('乙')
    expect(split).not.toMatch(/建议选|照此选|推荐选|无推荐.*推荐/)
    expect(split).not.toContain('按结论推进')
    expect(split).not.toContain('- 结论:未收敛,推荐')
  })
})

describe('S15 每轮回带基本问题与交锋账本', () => {
  it('已决事项收集:concession 里非定义的接受行进已决账本,定义行归判据账本', () => {
    // 线上实测:R16 定"轮=2h 人在场"、R18 两合取,既不在未决清单(已解决不列),
    // 也不在判据锁存(不是定义),下一轮 invisible,R19 换个角度重开。
    const session = {
      transcript: [
        {
          seq: 1, role: 'challenger', round: 16,
          text: '## 详细论证\nxx\nconcession\n- 接受轮=2h 人在场,证据充分。\n- 接受横连贯=结构尺,作为判据。\n## 本轮变化\n无\nMODEL:x',
        },
      ],
    }
    const defs = settledDefsOf(session as never)
    const items = settledItemsOf((session as never as { transcript: Array<{ role: string; text: string }> }).transcript)
    const viaSession = settledItemsOfSession(session as never)
    // 定义行归判据账本,不进已决(同源判据 isSettledDefLine,两边不重账)。
    expect(isSettledDefLine('接受横连贯=结构尺,作为判据')).toBe(true)
    expect(isSettledDefLine('接受轮=2h 人在场')).toBe(false)
    // 定义行归判据账本,不进已决。
    expect(defs.some((d) => d.includes('横连贯'))).toBe(true)
    expect(items.some((d: string) => d.includes('横连贯'))).toBe(false)
    // 非定义接受行进已决账本。
    expect(items.some((d: string) => d.includes('轮=2h'))).toBe(true)
    // 已决行不重复收录同一条;session 版与纯函数版同源。
    expect(items.filter((d: string) => d.includes('轮=2h')).length).toBe(1)
    expect(viaSession).toEqual(items)
  })

  it('焦点块带已决段:已决不得重开,除非给反例;三本账各就其位', () => {
    const f = formatPendingFocus(['补成本分列'], ['横连贯=结构尺'], ['轮=2h 人在场'])
    expect(f).toContain('待决清单')
    expect(f).toContain('已接受判据')
    expect(f).toContain('已决事项')
    expect(f).toContain('轮=2h 人在场')
    expect(f).toMatch(/不得重开|重开.*反例|反例.*重开/)
    // 三本账都不空 → 三段全在;全空 → 老行为返回 ''。
    expect(formatPendingFocus([], [], [])).toBe('')
    expect(formatPendingFocus([], [], ['轮=2h'])).toContain('已决事项')
  })
})

describe('S16 白名单工具笼', () => {
  it('双名单只给只读:辩手六项、制图员三项,写盘/执行/套娃一律不在', () => {
    // 辩论结论:辩手六项、制图员三项。只读 = 读文件找证据 + 联网查证。
    expect([...DEBATER_TOOL_ALLOW].sort()).toEqual(['glob', 'grep', 'read', 'read_image', 'web_fetch', 'web_search'])
    expect([...SYNTH_TOOL_ALLOW].sort()).toEqual(['glob', 'read', 'read_image'])
    const banned = ['write', 'edit', 'pwsh', 'subagent', 'subagent_fork', 'workflow', 'ask_user_question', 'present', 'create_goal', 'todo_write', 'interrupt_agent', 'send_message', 'list_agents', 'job_kill', 'exit_plan_mode']
    for (const n of [...DEBATER_TOOL_ALLOW, ...SYNTH_TOOL_ALLOW]) {
      expect(banned.includes(n)).toBe(false)
    }
  })

  it('角色取名单:辩手(builder/challenger)六项,制图员(synthesizer)三项', () => {
    expect(toolAllowFor('builder')).toEqual(DEBATER_TOOL_ALLOW)
    expect(toolAllowFor('challenger')).toEqual(DEBATER_TOOL_ALLOW)
    expect(toolAllowFor('synthesizer')).toEqual(SYNTH_TOOL_ALLOW)
  })

  it('启动核对:种子名单与宿主实际表取交集,失效名剔掉并留痕(不整场毙掉)', () => {
    // 线上教训:全局表改名时 allow 列 unknown 名会整场抛错。
    // 交集源 = host 侧 schemas(parent) 的全局视图,取不到(undefined)按种子先发、交系统校验。
    const r = resolveToolAllow(['read', 'glob', '改名了的工具'], ['read', 'glob', 'grep'])
    expect(r.allow).toEqual(['read', 'glob'])
    expect(r.dropped).toEqual(['改名了的工具'])
    // 取不到实际表(undefined) → 按种子先发,不剔(挑战者终轮结论:让系统自己校验报错)。
    const u = resolveToolAllow(['read', 'glob'], undefined)
    expect(u.allow).toEqual(['read', 'glob'])
    expect(u.dropped).toEqual([])
    expect(u.unverified).toBe(true)
    // 取到但交集为空 → 显式失败,不无笼裸奔(建构者终轮:终态定为直接失败)。
    expect(() => resolveToolAllow(['改名了的工具'], ['read'])).toThrow('empty-allow')
  })

  it('visibleNamesOf:从 schemas 原始形状里抽名字,非字符串一律丢掉', () => {
    expect(visibleNamesOf([{ name: 'read' }, { name: 42 }, {}, { name: 'glob' }])).toEqual(['read', 'glob'])
    expect(visibleNamesOf(undefined)).toEqual([])
  })

  it('笼标签进已启动行:会话可见生效笼型,不只写日志', () => {
    // 辩论结论:笼型并入已启动进度行。
    expect(cageLabel(['read', 'glob'], []).includes('白名单')).toBe(true)
    expect(cageLabel(['read'], ['改名了的工具']).includes('剔除')).toBe(true)
    expect(cageLabel(['read'], [], true).includes('未核对')).toBe(true)
  })

  it('执行期 guard:scope-local 的 subagent 拦掉,普通读工具放行', () => {
    // restrict/allow 只动全局层,scoped 注册随后合并——这类名字必须执行时再拦一道。
    expect(typeof scopedToolGuard({ name: 'subagent' })).toBe('string')
    expect(scopedToolGuard({ name: 'read' })).toBe(undefined)
    expect(scopedToolGuard({ name: 'write' })).toBe(undefined)
  })
})

describe('S17 双停与可观测(原名会话接管)·打断标记', () => {
  const tr = (seq: number, role: 'builder' | 'challenger', round: number): TranscriptEntry => ({ seq, role, round, text: 't' })
  it('interruptMarkOf:空实录记 null,有实录记末条位置', () => {
    // 打断点 = transcript 最后一条的位置,面板照此画线,不猜不编。
    expect(interruptMarkOf([], 2)).toBe(null)
    expect(interruptMarkOf([tr(1, 'builder', 0), tr(2, 'challenger', 1)], 1)).toEqual({ round: 1, seq: 2 })
  })

  it('parentBusyOf:只认 running,别的状态一律算闲', () => {
    // parent.status 只有 idle|running 两种(unknown 形状按闲处理,不误报忙)。
    expect(parentBusyOf({ status: 'running' })).toBe(true)
    expect(parentBusyOf({ status: 'idle' })).toBe(false)
    expect(parentBusyOf({})).toBe(false)
    expect(parentBusyOf(null)).toBe(false)
  })

  it('interruptPlanOf:一键双停的执行计划(先停 parent turn,后 abort 后台)', () => {
    // keepInbox:true 是关键——用户打断时说的那句话要留着,不清空。
    expect(interruptPlanOf('sid-1')).toEqual({ cancelKind: 'user', keepInbox: true })
  })

  it('interruptParentErrorOf:自建局报 no-placeholder-turn,老局缺 sid 报 no-parent-sid', () => {
    // 有 parentSid 时前台有东西可停,返回空串(调用方走 cancel 分支)。
    expect(interruptParentErrorOf('sid-1')).toBe('')
    expect(interruptParentErrorOf('sid-1', false)).toBe('')
    // 自建局:前台本来就没占位 turn,无事可停——可读原因,不是报错。
    expect(interruptParentErrorOf(null, false)).toBe('no-placeholder-turn')
    // 老记录缺 placeholderRaised(undefined)按缺 sid 处理,保持旧行为。
    expect(interruptParentErrorOf(null)).toBe('no-parent-sid')
    expect(interruptParentErrorOf(null, true)).toBe('no-parent-sid')
    expect(interruptParentErrorOf(null, undefined)).toBe('no-parent-sid')
  })
})

describe('ADR-0027 前台占位 hold', () => {
  it('HOLD_TOOL_NAME 唯一名:面板/manifest/门禁同源', () => {
    expect(HOLD_TOOL_NAME).toBe('debate_hold_foreground')
  })
  it('shouldHoldResolve:running 才挂起,结算态即返回', () => {
    expect(shouldHoldResolve('running')).toBe(false)
    expect(shouldHoldResolve('done')).toBe(true)
    expect(shouldHoldResolve('stopped')).toBe(true)
    expect(shouldHoldResolve('failed')).toBe(true)
  })
  it('holdReturnTextOf:三种结算态文案可讲,不灌全文', () => {
    expect(holdReturnTextOf({ id: 'se-1', status: 'done', config: { auto: { question: '上 K8s?' } } })).toContain('已结束')
    expect(holdReturnTextOf({ id: 'se-1', status: 'stopped' })).toContain('已中止')
    expect(holdReturnTextOf({ id: 'se-1', status: 'failed' })).toContain('已失败')
    expect(holdReturnTextOf({ id: 'se-1', status: 'stopped' })).toContain('结束本轮')
    expect(holdReturnTextOf({ id: 'se-1', status: 'done' })).toContain('系统写入会话区')
  })
  it('holdReturnTextOf:done 仅给结算回执,不要求模型复述、不灌全文', () => {
    const text = holdReturnTextOf({
      id: 'se-1', status: 'done',
      config: { auto: { question: '补吗?' } },
      rounds: [
        { round: 1, builderAgree: false, challengerAgree: false, builderAnswer: '先铺四候选', challengerAnswer: '打脸前提' },
        { round: 2, builderAgree: true, challengerAgree: true, builderAnswer: '都不补', challengerAnswer: '都不补' },
      ],
      stopReason: 'convergence',
      decisionSummary: '## 决策摘要\n都不补,维持一份。',
    })
    expect(text).toContain('已结束')
    expect(text).toContain('面板')
    expect(text).not.toContain('先铺四候选')
    expect(text).not.toContain('普通文字回复')
  })
  it('holdPromptOf:拉起语点名 hold 工具 + sessionId(裸写不带引号);首句标题态', () => {
    const p = holdPromptOf('se-9')
    expect(p).toContain(HOLD_TOOL_NAME)
    expect(p).toContain('se-9')
    expect(p).not.toContain('"se-9"')
    // 无问题时首句仍是开放辩论标题态,不拿工具自述当标题。
    expect(p.startsWith('开放辩论')).toBe(true)
    // 有问题时首句带问题:宿主自动标题取首句即人话标题。
    const pq = holdPromptOf('se-9', 'live要补module吗?')
    expect(pq.startsWith('开放辩论「live要补module吗?」')).toBe(true)
    expect(pq).toContain('se-9')
    expect(pq).not.toContain('"se-9"')
    // 循环协议:waitRound 水位 + 终局收尾 + 不复述,占位只负责占住 turn。
    expect(p).toContain('waitRound')
    expect(p).toContain('系统直接显示到会话区')
    expect(p).toContain('终局')
    expect(p).toContain('不要复述小结')
    expect(p).not.toContain('普通文字回复')
  })
  it('holdRoundLineOf/holdRoundTextOf:按轮小结与终局行格式同形,不灌全文', () => {
    const rec = { round: 2, builderAgree: true, challengerAgree: true, builderAnswer: '都不补', challengerAnswer: '都不补' }
    // 终局行与按轮行同一函数成形,两处文案永不同形。
    expect(holdRoundLineOf(rec)).toBe('R2 ✅双方一致: 都不补')
    expect(holdRoundLineOf({ round: 1, builderAgree: true, challengerAgree: false, builderAnswer: '', challengerAnswer: '' })).toContain('⏳一方让步')
    // 交锋轮文案:带 R 行 + waitRound 续调指引。
    const rt = holdRoundTextOf({ id: 'se-1', status: 'running', rounds: [rec] }, 2, false)
    expect(rt).toContain('R2 ✅双方一致: 都不补')
    expect(rt).toContain('waitRound 填 2')
    expect(rt).toContain('系统写入会话区')
    // 开题文案:transcript 首段拼底料,指引等第 1 轮。
    const ot = holdRoundTextOf({
      id: 'se-1', status: 'running',
      transcript: [
        { role: 'builder', round: 0, text: '建构主张 A' },
        { role: 'challenger', round: 0, text: '挑战主张 B' },
      ],
    }, 0, true)
    expect(ot).toContain('开题')
    expect(ot).toContain('建构主张 A')
    expect(ot).toContain('挑战主张 B')
    expect(ot).toContain('waitRound 填 0')
    expect(ot).toContain('开题小结已由系统写入会话区')
    // 缺记录不炸,退化为面板指引 + 续调。
    const miss = holdRoundTextOf({ id: 'se-1', status: 'running', rounds: [] }, 3, false)
    expect(miss).toContain('面板')
    expect(miss).toContain('waitRound 填 3')
  })
  it('waitForDebateSettlement:按轮水位——已超直接过,未达挂起,落定走 settled', async () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    const mk = (status: 'running' | 'done', round: number) => ({
      id: `w-${status}-${round}-${Math.random()}`, config: r.config, status, round,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    })
    // 落定局水位 Infinity:任何 waitRound 都走 settled。
    expect(holdSettledRoundOf(mk('done', 2))).toBe(Number.POSITIVE_INFINITY)
    expect(holdSettledRoundOf(mk('running', 1))).toBe(1)
    const s = mk('running', 1)
    sessions.set(s.id, s)
    try {
      // 水位 1 > 已见 -1:直接过,不挂起。
      const now = await waitForDebateSettlement(s.id, new AbortController().signal, -1)
      expect(now).toEqual({ settled: false, round: 1, opening: false })
      // 水位 1 == 已见 1:挂起;唤醒后仍是同一轮(误唤醒不推进水位)。
      const ctl = new AbortController()
      const p = waitForDebateSettlement(s.id, ctl.signal, 1)
      expect(notifyHoldSettled(s.id)).toBe(1)
      expect(await p).toEqual({ settled: false, round: 1, opening: false })
      // 落定后唤醒走 settled。
      s.status = 'done'
      const fin = await waitForDebateSettlement(s.id, new AbortController().signal, 1)
      expect(fin).toEqual({ settled: true })
    } finally {
      sessions.delete(s.id)
    }
  })
  it('mirrorSourceOf:plugin 自有 kind(非 notice 折叠态),不冒充用户', () => {
    expect(MIRROR_SOURCE_KIND).toBe('plugin:dsh-session-enhance')
    expect(MAIN_NODE_SOURCE_KIND).toBe('user')
    expect(MAIN_NODE_ID_PREFIX).toBe('se-main-')
    expect(MIRROR_SUMMARY_MAX).toBe(120)
    const s1 = mirrorSourceOf('⏳ 建构者开写中(单线)…')
    expect(s1).toEqual({ kind: 'plugin:dsh-session-enhance' })
    expect(s1.kind).not.toBe('user')
    expect((s1 as any).form).toBeUndefined()
    // v4 拒收裸 plugin 包装:kind 里不再带 plugin 字段。
    expect('plugin' in s1).toBe(false)
    // 里程碑主节点必须 kind:'user'——DSH 0.4 UI 对所有其他 kind 一律折叠,与 form 无关。
    expect(mainNodeSourceOf()).toEqual({ kind: 'user', [MAIN_NODE_SOURCE_MARKER]: 'milestone' })
  })
  it('appendMirror:主节点走 user kind + se-main- id + ⚔ 前缀,过程行走折叠 plugin kind', () => {
    const appended: Array<{ type: string; data: any; opts: any }> = []
    const parent = { session: { append: (type: string, data: any, opts: any) => appended.push({ type, data, opts }) } }
    const sess = { mirrorToChat: true, mirrorCount: 0, mirrorError: null as string | null } as any
    appendMirror(parent as any, sess, '📍 第 1/5 轮小结', true)
    appendMirror(parent as any, sess, '⏳ 第 2 轮建构方开写中', false)
    expect(appended).toHaveLength(2)
    expect(appended[0]).toMatchObject({
      type: 'user/message',
      opts: { surfaceOp: 'append' },
    })
    expect(appended[0].data.source).toEqual({ kind: 'user', [MAIN_NODE_SOURCE_MARKER]: 'milestone' })
    expect(appended[0].data.id.startsWith('se-main-')).toBe(true)
    expect(appended[0].data.content[0].text.startsWith('⚔ 辩论:📍')).toBe(true)
    expect(appended[1].data.source).toEqual({ kind: 'plugin:dsh-session-enhance' })
    expect(appended[1].data.id.startsWith('se-mirror-')).toBe(true)
    expect(appended[1].data.content[0].text).toBe('⏳ 第 2 轮建构方开写中')
    expect(sess.mirrorCount).toBe(2)
  })
  it('resolveAuto:里程碑主节点虽用 user kind,仍不被当新辩题', () => {
    const events = [
      { type: 'user/message', data: { id: 'se-main-se-1-abc', role: 'user', content: [{ type: 'text', text: '⚔ 辩论:📍 第 3/5 轮小结 - 判定：R3 ✅双方一致' }], source: { kind: 'user' } } },
    ]
    expect(resolveAuto(events, '').question).toBe('')
  })
  it('runHostDebate:try 内异常时 catch 能拿到 parent 并直写失败主节点(不二次崩溃)', async () => {
    const appended: Array<{ type: string; data: any }> = []
    const parent = {
      session: {
        id: 'p1',
        append: (type: string, data: any) => appended.push({ type, data }),
        snapshotEvents: () => [{ type: 'system/message', data: {} }],
      },
    }
    const r = normalizeConfig({})
    if (!('config' in r)) throw new Error('bad config')
    const s: any = {
      id: 'se-catch-scope', config: r.config, status: 'running', round: -1,
      transcript: [], map: null, mapText: null, error: null, mirrorToChat: true,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: 'p1', stopReason: null, rounds: [],
      mode: 'oneShot', residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
    const ctx = { get: () => undefined } as any
    await runHostDebate(ctx, s, '', 'p1', new AbortController().signal, parent)
    expect(s.status).toBe('failed')
    expect(s.error).toContain('subagents service unavailable')
    expect(appended.some((e) => e.data.source.kind === 'user' && e.data.id.startsWith('se-main-') && e.data.content[0].text.includes('❌ 辩论失败'))).toBe(true)
  })
  it('closePlaceholderTurn:cancel 只停 turn,keepInbox 留消息;无 parent 不炸;没拉起不收', () => {
    const calls: unknown[][] = []
    const parent = { cancel: (...a: unknown[]) => { calls.push(a) } }
    expect(closePlaceholderTurn(parent, { parentSid: 'p1' })).toEqual({ closed: true, reason: null })
    expect(calls).toEqual([[{ kind: 'user' }, { keepInbox: true }]])
    expect(closePlaceholderTurn(parent, { parentSid: null })).toEqual({ closed: false, reason: 'no-parent-sid' })
    expect(closePlaceholderTurn(null, { parentSid: 'p1' })).toEqual({ closed: false, reason: 'no-cancel' })
    expect(closePlaceholderTurn(parent, { parentSid: 'p1', placeholderRaised: false })).toEqual({ closed: false, reason: 'never-raised' })
    expect(calls).toEqual([[{ kind: 'user' }, { keepInbox: true }]])
  })
  it('终局收尾:主节点全由 host 直写,统一宏任务收 turn,不等模型发文字', () => {
    expect(HOLD_SETTLEMENT_GRACE_MS).toBe(0)
    const calls: unknown[][] = []
    const parent = { cancel: (...a: unknown[]) => { calls.push(a) } }
    const sess = { parentSid: 'p1', placeholderRaised: true }
    expect(schedulePlaceholderClose(parent, sess)).toEqual({ scheduled: true, delayMs: 0 })
    expect(calls).toEqual([])
    expect(schedulePlaceholderClose(parent, { ...sess, placeholderRaised: false }).scheduled).toBe(false)
  })
  it('waitFor/notify:running 挂起,settlement 唤醒;已落定直接过', async () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    const s: { id: string; config: typeof r.config; status: 'running' | 'done' | 'failed' | 'stopped'; round: number;
      transcript: TranscriptEntry[]; map: null; mapText: null; error: null; mirrorToChat: boolean;
      progress: string; mirrorCount: number; mirrorError: null; parentSid: null; stopReason: null; rounds: DebateRound[];
      mode: 'oneShot'; residentError: null; cageNote: null; interruptedAt: null; parentBusy: null; streaming: Record<string, never>; decisionSummary: null;
      reportRel: null; persistError: null; reportError: null; sweepError: null; sweptSessions: never[]; restored: boolean;
      createdAt: number; updatedAt: number } = {
      id: 'hold-ut', config: r.config, status: 'running', round: -1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
    sessions.set(s.id, s)
    try {
      const ctl = new AbortController()
      const p = waitForDebateSettlement(s.id, ctl.signal)
      expect(notifyHoldSettled(s.id)).toBe(1)
      await p
      s.status = 'done' as const
      await waitForDebateSettlement(s.id, new AbortController().signal)
    } finally {
      sessions.delete(s.id)
    }
  })
  it('executeHoldTool:已落定直接回文案;未知局/缺参抛错不挂起', async () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    const s = {
      id: 'hold-ut2', config: r.config, status: 'done' as const, round: 1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
    sessions.set(s.id, s)
    try {
      const text = await executeHoldTool({ sessionId: s.id }, { signal: new AbortController().signal })
      expect(text).toContain('已结束')
      // 模型照抄带引号/空白的 id 也能查到局(拉起语裸写 + 剥离兜底,双保险)。
      const quoted = await executeHoldTool({ sessionId: ` "${s.id}" ` }, { signal: new AbortController().signal })
      expect(quoted).toContain('已结束')
      await expect(executeHoldTool({}, { signal: new AbortController().signal })).rejects.toThrow('requires sessionId')
      await expect(executeHoldTool({ sessionId: 'no-such' }, { signal: new AbortController().signal })).rejects.toThrow('unknown debate session')
    } finally {
      sessions.delete(s.id)
    }
  })
  it('executeHoldTool:running 水位已超直接回本轮小结,不挂起', async () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    const s = {
      id: 'hold-ut4', config: r.config, status: 'running' as const, round: 2,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null,
      rounds: [
        { round: 2, builderAgree: true, challengerAgree: true, builderAnswer: '都不补', challengerAnswer: '都不补' },
      ] as unknown as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
    sessions.set(s.id, s)
    try {
      // waitRound -1 < 水位 2:直接回 R2 小结 + 续调指引,不挂起。
      const text = await executeHoldTool({ sessionId: s.id, waitRound: -1 }, { signal: new AbortController().signal })
      expect(text).toContain('R2 ✅双方一致')
      expect(text).toContain('waitRound 填 2')
    } finally {
      sessions.delete(s.id)
    }
  })
  it('executeHoldTool:running 挂起可被 abort 打断(双停:后台 controllers 跟停)', async () => {
    const r = normalizeConfig({ maxRounds: 2 })
    if (!('config' in r)) throw new Error('bad config')
    const s = {
      id: 'hold-ut3', config: r.config, status: 'running' as const, round: 1,
      transcript: [] as TranscriptEntry[], map: null, mapText: null, error: null, mirrorToChat: false,
      progress: '', mirrorCount: 0, mirrorError: null, parentSid: null, stopReason: null, rounds: [] as DebateRound[],
      mode: 'oneShot' as const, residentError: null, cageNote: null, interruptedAt: null, parentBusy: null, streaming: {}, decisionSummary: null,
      reportRel: null, persistError: null, reportError: null, sweepError: null, sweptSessions: [], restored: false,
      createdAt: 0, updatedAt: 0,
    }
    sessions.set(s.id, s)
    const bg = new AbortController()
    __testControllers.set(s.id, bg)
    try {
      const ctl = new AbortController()
      // waitRound 与水位持平(1==1)才真挂起:缺省 -1 在水位 1 下会直接返回,不再挂起。
      const p = executeHoldTool({ sessionId: s.id, waitRound: 1 }, { signal: ctl.signal })
      ctl.abort()
      await expect(p).rejects.toThrow('aborted')
      // 双停关键一跳:前台 abort 必须把后台 controllers 也 abort 掉,不能只停前台。
      expect(bg.signal.aborted).toBe(true)
    } finally {
      __testControllers.delete(s.id)
      sessions.delete(s.id)
    }
  })
})
