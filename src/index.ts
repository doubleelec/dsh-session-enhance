/**
 * dsh-session-enhance — Host 半区(原生包)。
 *
 * 两条线:
 * 1. webServer JSON 路由 /dsh-session-enhance/api/*:面板建单(start,带 sessionId+hint)后
 *    host 直接以后台任务跑完全程(open→round×N→synthesize),不再经过输入框触发语;
 *    state 轮询取实况,stop 中止。
 * 2. 模型工具:唯一阻塞式 hold 工具 debate_hold_foreground(ADR-0027 前台占位)。
 *    人工操作插件,论证不走模型工具(host 直驱走 subagents 服务);hold 只占住
 *    发起会话的 turn(调即运行态),除进度外不做论证。
 *    v0.15:开题/每轮小结/终局总结由 host 直接以 user kind 气泡写进会话区,
 *    不再依赖模型转发(模型转发在第 3 轮后频繁漏发),hold 彻底退化为纯占位。
 *
 * v0.3:host 直驱(parent 取自 ctx.agents.get(sessionId),agentOptions 锁定辩手模型)。
 */
import type { Context } from 'cordis'
import { rm } from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

import type { DebateConfig, DebateMap, DebateRound, DebateStatus, StopReason, TranscriptEntry } from './debate/debate'
import type { AgentsLike, ParentAgent, ResidentAgent, ResidentPair, TextContentBlock, AgentPresetsLike, ResidentSetupCtx, SubagentsLike } from './host/types'
export type { AgentsLike, ParentAgent, ResidentAgent, ResidentPair, TextContentBlock, AgentPresetsLike, ResidentSetupCtx, SubagentsLike } from './host/types'
import { DEBATER_TOOL_ALLOW, SYNTH_TOOL_ALLOW, toolAllowFor, resolveToolAllow, visibleNamesOf, cageLabel, scopedToolGuard, askSubagent, askSubagentWithRepair, textOf, turnVerdict, STEP_STALL_MS, STEP_HARD_CAP_MS, PROGRESS_POLL_MS } from './host/cage'
export { DEBATER_TOOL_ALLOW, SYNTH_TOOL_ALLOW, toolAllowFor, resolveToolAllow, visibleNamesOf, cageLabel, scopedToolGuard, askSubagent, askSubagentWithRepair, turnVerdict, STEP_STALL_MS, STEP_HARD_CAP_MS, PROGRESS_POLL_MS } from './host/cage'
import { SUBAGENT_DELEGATION_CONTEXT, RESIDENT_TURN_ATTEMPTS, readResidentEvents, heartbeatOf, extractHandoffConclusion, epochStopReason, epochStopDetail, createResidentPair, isRetriableTurnError, driveResidentTurn, driveResidentTurnWithMeta } from './host/resident'
export { SUBAGENT_DELEGATION_CONTEXT, RESIDENT_TURN_ATTEMPTS, readResidentEvents, heartbeatOf, extractHandoffConclusion, epochStopReason, epochStopDetail, createResidentPair, isRetriableTurnError, driveResidentTurn, driveResidentTurnWithMeta } from './host/resident'
import { DEFAULT_CONFIG, normalizeAnswer, isContinuationHint, isHoldControlText, needsQuestionRefinement, buildQuestionRefinePrompt, validateRefinedQuestion, SETTLED_DEFS_MAX, isOneSidedAccept, isTopicLoop, classifyQuestion, extractSessionContext, buildBuilderPrompt, buildBuilderRoundPrompt, buildChallengerPrompt, buildSynthesizerPrompt, buildSynthesizerRepairPrompt, isSynthesisUsable, buildStructuredSynthesisFallback, renderTranscriptForSynthesizer, toDebateRound, roundConverged, convergedAtCap, isSaturated, pendingStalled, slimHandoff, formatPendingFocus, sectionText, missingSections, parseAnswer, parseGaps, gapAge, extractDecisionSummary, buildFallbackSummary, DECISION_SECTION, isMirrorNoise, settledItemsOf, evaluateStopDecision, evaluateStopGates, computeDebateStage, classifyDebateError } from './debate/debate'
import { isMethodologyId, resolveMethodology } from './debate/methodology'
export { isTopicLoop }
export { renderTranscriptForSynthesizer, answerShapeOf, answerSpecOf } from './debate/debate'
import { BUILD_VERSION, assessVersions, type VersionFacts } from './version'
import { fromRecord, markInterrupted, renderReport, reportRelPath, STORAGE_TABLE, STORAGE_UNIT, toRecord } from './debate/persist'
import { findLens, type LensTemplate } from './debate/lenses'
// 跨仓任务(task):scan/build/launch/report/collect/stop —— 从 dsh-task-launcher 移植(ADR-0025)。
import { scanParent, defaultDeps as taskDefaultDeps } from './cross_tasks/scan'
import { buildMaterials, handoffText, reportFileName, reportMarkdown, assertAscii as assertTaskAscii, leftoverPlaceholders, DEFAULT_DIRECTIVE_TEMPLATE, DEFAULT_TO_TEMPLATE } from './cross_tasks/materials'
import { ensureGroupedSession, clearTempHandles as clearTaskTempHandles } from './cross_tasks/ensure-session'
import { parseRecommendText } from './cross_tasks/recommend'
import { describeRepos, defaultDescDeps as taskDescDeps } from './cross_tasks/candidates'

/** 请求面(结构子集,镜像 explorer)。 */
export interface DebateHttpRequest {
  url?: string
  method?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator](): AsyncIterator<string | Uint8Array>
}

/** 响应面(结构子集,镜像 explorer)。 */
export interface DebateHttpResponse {
  statusCode: number
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string | Uint8Array): void
}

/** cordis Context 增强:webServer 路由注册 + tools 注册 + subagents + workflowEngine。 */
declare module 'cordis' {
  interface Context {
    webServer: {
      register(route: { kind: 'exact' | 'prefix'; path: string; handler: (req: DebateHttpRequest, res: DebateHttpResponse) => void | Promise<void> }): () => void
    }
    tools?: {
      register(def: unknown): () => void
    }
  }
}

/**
 * 前台占位 hold 工具名(ADR-0027):唯一阻塞式模型工具例外(S28 修订)。
 * 模型在占位 turn 内调它即挂起 = 运行态(蓝字 + 停止按钮);execute 内 await
 * 辩论 settlement,除进度外不做论证。
 */
export const HOLD_TOOL_NAME = 'debate_hold_foreground'

/**
 * 终局唤醒后收占位 turn 的宏任务延迟(ms)。
 * 只避开同 tick cancel 把 hold tool/result 标成 aborted,不再等模型发正文:
 * 开题/轮次小结/终局总结已由 host 直写进会话区(v0.15),模型无需转发。
 * 用户点停走 /api/interrupt 直接 cancel,不依赖这里的延迟。
 */
export const HOLD_SETTLEMENT_GRACE_MS = 0 as const

/**
 * 排一次占位 turn 收尾:有 hold 等待者被唤醒时给模型一段发文字的窗口,
 * 否则沿用原来的一个宏任务。cancel 失败只留痕,不掩盖辩论结果。
 */
export function schedulePlaceholderClose(
  parent: unknown,
  session: { parentSid: string | null; placeholderRaised?: boolean },
): { scheduled: boolean; delayMs: number } {
  if (session.placeholderRaised === false || !session.parentSid) return { scheduled: false, delayMs: 0 }
  const p = parent as { cancel?: (cause: unknown, opts?: unknown) => void } | null | undefined
  if (!p || typeof p.cancel !== 'function') return { scheduled: false, delayMs: 0 }
  const delayMs = HOLD_SETTLEMENT_GRACE_MS
  const doClose = (): void => {
    try { closePlaceholderTurn(parent, session) } catch { /* 收尾失败不掩盖辩论结果 */ }
  }
  try {
    if (typeof setTimeout === 'function') { setTimeout(doClose, delayMs); return { scheduled: true, delayMs } }
    doClose()
    return { scheduled: false, delayMs: 0 }
  } catch {
    doClose()
    return { scheduled: false, delayMs: 0 }
  }
}

/** hold 是否该返回:辩论不在 running 即结算态(done/failed/stopped 任一)。纯函数,可单测。 */
export function shouldHoldResolve(status: DebateStatus): boolean {
  return status !== 'running'
}

/**
 * hold 工具注册实况(ADR-0027):注册成功与否 + 失败原因。
 * 静默失败会让整条占位链消失而无人知晓,所以状态经 /api/version 暴露。
 */
let holdToolRegistered = false
let holdToolError: string | null = null

/** 单轮小结行(hold 终局文案与按轮唤醒文案共用,ADR-0014 一处成形,两处同形)。
 * mark:双方倾向;答案首选建构者、空则挑战者;超 80 字截断。
 */
export function holdRoundLineOf(r: { round: number; builderAgree: boolean; challengerAgree: boolean; builderAnswer: string; challengerAnswer: string }): string {
  const ans = (r.builderAnswer ?? '').trim() !== '' ? r.builderAnswer.trim() : (r.challengerAnswer ?? '').trim()
  const short = ans.length > 80 ? `${ans.slice(0, 79)}…` : ans
  const mark = r.builderAgree && r.challengerAgree ? '✅双方一致' : r.builderAgree || r.challengerAgree ? '⏳一方让步' : '⚔️仍有分歧'
  return `R${r.round} ${mark}: ${short !== '' ? short : '(无答案,见面板)'}`
}

/** 单轮唤醒文案(纯函数):后台每完成一轮就唤醒 hold,模型把这条小结发到会话区
 * (v0.15 已改为 host 直写,这里只给模型一个状态回执,让它知道 waitRound 该填本轮)。
 * opening=true 是开题完成(round 0):transcript 里取双方开题首段拼小结底料。
 * 内容全部来自 rounds/transcript,不灌全文;超长截断。
 */
export function holdRoundTextOf(
  session: {
    id: string
    status: DebateStatus
    config?: { auto?: { question?: string } | null; maxRounds?: number }
    rounds?: Array<{ round: number; builderAgree: boolean; challengerAgree: boolean; builderAnswer: string; challengerAnswer: string }>
    transcript?: Array<{ role: string; round: number; text: string }>
  },
  round: number,
  opening: boolean,
): string {
  const q = session.config?.auto?.question
  const what = q !== undefined && q !== '' ? `「${q}」` : `会话 ${session.id}`
  if (opening) {
    const tx = Array.isArray(session.transcript) ? session.transcript : []
    const findLast = (role: string): string => {
      for (let i = tx.length - 1; i >= 0; i--) {
        const e = tx[i]
        if (e && e.role === role && e.round === 0) return e.text ?? ''
      }
      return ''
    }
    const clipped = (t: string, n: number): string => {
      const s = (t ?? '').trim().split('\n')[0] ?? ''
      return s.length > n ? `${s.slice(0, n - 1)}…` : s
    }
    const b = clipped(findLast('builder'), 80)
    const c = clipped(findLast('challenger'), 80)
    return [
      `开题已出${what}(双方互盲,立场已铺开):`,
      `建构者: ${b !== '' ? b : '(见面板 transcript)'}`,
      `挑战者: ${c !== '' ? c : '(见面板 transcript)'}`,
      '开题小结已由系统写入会话区；请继续调用 hold 等第 1 轮(waitRound 填 0)。',
    ].join('\n')
  }
  const rounds = Array.isArray(session.rounds) ? session.rounds : []
  const rec = rounds.find((r) => r.round === round)
  const line = rec ? holdRoundLineOf(rec) : `R${round} （记录缺失，详见面板 transcript）`
  return `第 ${round} 轮已完成${what}：${line}\n本轮小结已由系统写入会话区；请继续调用 hold 等下一轮(waitRound 填 ${round})。若已终局，结束本轮。`
}

/** hold 返回文案(纯函数,给模型一个可讲的收尾,不灌全文)。
 * v0.15:终局总结由 host 直写会话区,这里只作 hold 的结算回执,
 * 让模型知道辩论已落定、可以结束占位 turn;不要求模型复述或补充观点。
 */
export function holdReturnTextOf(session: {
  id: string
  status: DebateStatus
  config?: { auto?: { question?: string } | null }
  rounds?: Array<{ round: number; builderAgree: boolean; challengerAgree: boolean; builderAnswer: string; challengerAnswer: string }>
  stopReason?: StopReason | null
  decisionSummary?: string | null
}): string {
  const q = session.config?.auto?.question
  const what = q !== undefined && q !== '' ? `「${q}」` : `会话 ${session.id}`
  if (session.status === 'stopped') return `辩论已中止${what}(用户点了停止/双停)，会话区已显示中止说明，结束本轮即可。`
  if (session.status !== 'done') {
    const err = (session as { error?: unknown }).error
    const why = typeof err === 'string' && err !== '' ? `(${err})` : ''
    return `辩论已失败${what}${why}，会话区已显示失败说明，错误详情见面板 state，结束本轮即可。`
  }
  return `辩论已结束${what}，轮次小结与终局总结已由系统写入会话区，完整记录见面板 transcript 与结论文档，结束本轮即可。`
}

/** 占位拉起语(host followup 进 parent inbox,模型照做即调 hold 占住 turn)。纯函数,可单测。
 * sessionId 裸写不带引号:模型照抄带引号的 id 会把引号当成 id 的一部分
 * (executeHoldTool 侧另有剥离兜底,双保险)。
 * 首句即标题态("开放辩论:〈问题〉…"):宿主按首轮内容自动起会话标题时,
 * 拿到的就是一句人话标题,而不是"前台挂起等待辩论结束"这种工具自述。
 * v0.15:开题/每轮小结/终局总结全由 host 直写会话区,占位模型只需循环调 hold
 * 占住 turn(运行态 + 停止按钮),不复述、不补充观点。
 */
export function holdPromptOf(sessionId: string, question?: string): string {
  const q = typeof question === 'string' && question.trim() !== '' ? `「${question.trim()}」` : null
  const head = q !== null ? `开放辩论${q}已在后台启动,会话 id 是 ${sessionId}。` : `开放辩论已在后台启动,会话 id 是 ${sessionId}。`
  return `${head}请循环执行：调用 ${HOLD_TOOL_NAME}(sessionId=${sessionId}, waitRound=你已见轮次；首次-1，开题后0，第N轮后N)。`
    + `开题小结、各轮小结与终局总结由系统直接显示到会话区；工具返回后按提示的 waitRound 继续调用 hold，直到返回已结束/中止/失败后结束本轮。不要复述小结、不要自行辩论或补充观点。`
}

/** 后台 settlement 后收前台占位 turn(无僵尸):cancel 只停 turn,keepInbox 留住用户消息。
 * 没拉起过占位(placeholderRaised=false)的局直接跳过:对没起过 turn 的 parent
 * 调 cancel 语义是空操作,但"没拉起就不收"更干净,也不污染 mirror/审计。
 * 收尾让位:先唤醒 hold 等待者拿结算文案自我收尾,等一个宏任务再 cancel——
 * 同 tick 内 cancel 会把 hold 的 tool call 记成 aborted(2026-10-30 实测:
 * 辩论正常 done,GUI 却显示"工具调用失败 Error: tool call aborted")。
 */
export function closePlaceholderTurn(parent: unknown, session: { parentSid: string | null; placeholderRaised?: boolean }): { closed: boolean; reason: string | null } {
  try {
    if (session.placeholderRaised === false) return { closed: false, reason: 'never-raised' }
    if (!session.parentSid) return { closed: false, reason: 'no-parent-sid' }
    const p = parent as { cancel?: (cause: unknown, opts?: unknown) => void } | null | undefined
    if (!p || typeof p.cancel !== 'function') return { closed: false, reason: 'no-cancel' }
    // v0.15:主节点全由 host 直写,不再等模型的 assistant 正文;hold 只是占位,
    // settlement 一到就收 turn,避免僵尸运行态。
    p.cancel({ kind: 'user' }, { keepInbox: true })
    return { closed: true, reason: null }
  } catch (e) {
    return { closed: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/** 一场辩论单。 */
interface DebateSession {
  id: string
  config: DebateConfig
  status: DebateStatus
  /** 已完成的交锋轮数(-1=未开题,0=已开题未交锋,>=1=交锋轮)。 */
  round: number
  transcript: TranscriptEntry[]
  map: DebateMap | null
  /** 制图原文(v0.2:结构化解析前原样返回,自然进会话)。 */
  mapText: string | null
  error: string | null
  /** S32: 结构化错误记录(可选)。 */
  errorRecord?: { stage: string; code: string; message: string; grade: string; attempt?: number; repair_attempted?: boolean; action: string } | null
  createdAt: number
  updatedAt: number
  /** 是否镜像到 parent 对话区(真实会话才 append;自建 parent 没有对话区,只进面板)。 */
  mirrorToChat: boolean
  /** 当前进度(秒级直播:点开始立刻有,每方开写/写完都更新,面板 2s 轮询展示)。 */
  progress: string
  /** 已镜像进对话区的条数(可观测:mirror 失败也不静默)。 */
  mirrorCount: number
  /** 最近一次镜像失败原因(成功时为 null)。 */
  mirrorError: string | null
  /** 实际使用的 parent 会话 id(面板传来的 sid 或兜底选的活体会话,自建 parent 时为 null)。 */
  parentSid: string | null
  /** 停机原因(null=未停)。 */
  stopReason: StopReason | null
  /** 每轮判定的解析输入(agree/answer/hasNewInfo)——停机理由可审计,不只给结论(ADR-0014)。 */
  rounds: DebateRound[]
  /** 实际驱动方式(single=单线分叉交替,resident=常驻交棒,oneShot=一次性起辩回退)。 */
  mode: 'single' | 'resident' | 'oneShot'
  /** S28: last round parse/repair metadata (transient, not persisted). */
  _lastParseMeta?: { builder: { source: 'structured' | 'legacy'; repair_attempted: boolean; repair_succeeded: boolean; errors: string[] }; challenger: { source: 'structured' | 'legacy'; repair_attempted: boolean; repair_succeeded: boolean; errors: string[] } }
  /** 单线/常驻建对失败原因(成功回退时也记,便于面板/探针看清为什么没走单线)。 */
  residentError: string | null
  /**
   * 生效笼型(S16):常驻建对时 schemas 核对的结果(剔除失效名/未核对),并入已启动进度行。
   * one-shot 无核对挂载点,记 null(种子名单仍生效,见 askSubagent)。
   * 落盘:重启后仍可回答"这局跑在什么笼子里"。
   */
  cageNote: string | null
  /**
   * 打断点(S17 双停与可观测,原名会话接管):stop/interrupt 时 transcript 停在哪(round/seq)。
   * transcript 本来就全保留,缺的只是"打断点在哪"这个映射——面板照此画线。
   * 开题前就停了记 null(没东西可指)。可选审计字段,老记录缺即 null(ADR-0021)。
   */
  interruptedAt: { round: number; seq: number } | null
  /**
   * 发起会话忙快照(S17 双停与可观测,原名会话接管):每轮边界采样一次 parent.status,只记 running/闲。
   * 落盘的是快照不是引用(恢复的局没有活着的 parent,快照只是"那时忙不忙")。
   * 可选审计字段,老记录缺即 false(ADR-0021)。
   */
  parentBusy: boolean | null
  /**
   * 实时流:正在写的各方当前 turn 流式累计文本(key=role),面板 2s 轮询即见打字机效果。
   * turn 落 transcript 即清对应项;synthesizer 走 one-shot 无流,只有进度文案。
   * kind=text 是 assistant 文本增量;kind=tools 是工具心跳(读文件阶段文本还没出来时)。
   */
  streaming: Record<string, { round: number; kind: 'text' | 'tools'; text: string }>
  /**
   * 收尾陈述(v4):辩论结束后贴进对话区的那段决策摘要,用户据此定下一步。
   * 优先取制图输出的「决策摘要」段;制图员漏写时用判定数据兜底(见 buildFallbackSummary)。
   */
  decisionSummary: string | null
  /**
   * 结论文档相对工作区的路径(写成功才有)。
   * 只存相对路径:绝对路径由 targetCwd + 它拼出来,工作区搬家/换机器后仍然有效。
   */
  reportRel: string | null
  /** 最近一次落盘失败原因(null=成功或还没试过)。持久化失败绝不静默,但也绝不许拖垮辩论。 */
  persistError: string | null
  /** 结论文档写入失败原因(null=成功或还没试过)。 */
  reportError: string | null
  /** 单线分叉清扫失败原因(null=清干净或本局没走单线)。清扫失败不掩盖辩论结果,只留痕。 */
  sweepError: string | null
  /** 本局清掉的分叉会话 id(文档已落盘,草稿纸已撕)。 */
  sweptSessions: string[]
  /** 本局是从磁盘恢复的(宿主重启后仍打得开),不是本进程新建的。 */
  restored: boolean
  /**
   * 落盘触发器(host 建单时注入)。
   * pushEntry/setProgress 是同步的(model 事件回调里),不能 await,只能靠这个钩子把 ctx 带进来。
   * 可选:纯函数单测环境没有它,所以缺了也必须一切照常。
   */
  flush?: () => void
  /**
   * 前台占位是否已拉起(ADR-0027):start 后 followup 成功即 true;自建 parent 跳过
   * 或拉起失败即 false,收尾 closePlaceholderTurn 直接跳过 cancel(没起过 turn 不用收)。
   * 可选审计字段,老记录缺即 undefined(按已拉起处理,保持旧行为)。
   */
  placeholderRaised?: boolean
}

/**
 * 缺口年龄(调用方拼好传给收尾/报告):逐轮从 transcript 原文抽缺口,算存活。
 * transcript 按 round 聚合(两侧输出拼一起抽);开题轮(round 0)也参与——
 * R0 点名、R10 还没补的缺口,正是"一致没覆盖什么"。
 */
export function gapSpansOf(session: DebateSession): import('./debate/debate').GapSpan[] {
  const byRound = new Map<number, string[]>()
  for (const e of session.transcript) {
    if (e.round < 0) continue
    const cur = byRound.get(e.round) ?? []
    cur.push(e.text)
    byRound.set(e.round, cur)
  }
  return gapAge([...byRound].map(([round, texts]) => ({ round, gaps: parseGaps(texts.join('\n\n')) })))
}

/**
 * 出处指针存在性探针:验指针相对 targetCwd 是否存在。
 * 动态 import(宿主 node 直跑;vitest 下失败则返回 null,调用方不验)。
 * 只验存在,不验行号(extractPointers 已剥掉行号)。
 */
async function pointerExistsFn(cwd: string | undefined): Promise<((p: string) => boolean) | null> {
  if (cwd === undefined || cwd === '') return null
  try {
    const fs = await import('node:fs') as unknown as { existsSync(p: string): boolean }
    const path = await import('node:path') as unknown as { join(...p: string[]): string }
    return (p: string) => {
      try {
        return fs.existsSync(path.join(cwd, p))
      } catch {
        return false
      }
    }
  } catch {
    return null
  }
}

/**
 * 会话区双通道身份(v4):
 *
 * - trace:过程行(谁在写、双方全文摘要、缺段告警、停机切换、文档路径)
 *   沿用 plugin 自有 kind。它在 UI 里是折叠的上下文注入行——折叠是预期,
 *   不占主视线,也不进模型的"用户问题"提取。
 * - main:开题/每轮小结/终局总结这类里程碑。实测 DSH 0.4 客户端
 *   (dsh-client-ui-chat)对所有 `source.kind !== 'user'` 的 user/message
 *   无差别折叠成 DisclosureRow(与该 kind 是不是自有插件名无关,甚至与
 *   form:'notice' 无关),所以去掉 form:notice 治不了——v0.14 的
 *   "无 notice 主节点"因此永远折叠,模型转发又会在第 3 轮后漏发。
 *   里程碑直接用 kind:'user' 写,但 id 与 text 都带 ⚔ 辩论 标记,
 *   resolveAuto / isMirrorNoise 按标记过滤,不污染后续问题提取,
 *   也不冒充真实用户输入(append 是日志追加,不开 turn、不进 inbox)。
 *
 * v4 生产者 kind 校验只要求 kind 非空字符串;`plugin:` 前缀保留
 * (dsh-session-format-v3-to-v4 producerKind 原样保留未登记 kind)。
 */
export const MIRROR_SOURCE_KIND = 'plugin:dsh-session-enhance' as const
export const MAIN_NODE_SOURCE_KIND = 'user' as const
/** 里程碑 source 上的插件标记(DSH v4 保留未知 attribution 字段),供客户端把气泡对齐到 assistant 侧。 */
export const MAIN_NODE_SOURCE_MARKER = 'x-dsh-session-enhance-milestone' as const
/** 里程碑主节点 id 前缀,与文本里的 ⚔ 辩论 前缀互为校验(任一命中即视为镜像)。 */
export const MAIN_NODE_ID_PREFIX = 'se-main-' as const
/** 兼容旧测试/旧调用点：notice 摘要上限常量（当前 mirror 不再使用 notice form）。 */
export const MIRROR_SUMMARY_MAX = 120 as const

/** text 是否是辩论镜像行(过程行 μ 里程碑共用口径:带 ⚔/⏳/📍 等标记前缀)。 */
export function isDebateMirrorText(text: string): boolean {
  return isMirrorNoise(text)
}

/**
 * 里程碑主节点判据(纯函数):id 带 se-main- 前缀 或 text 是镜像噪声。
 * resolveAuto 用它识别"启动问题行"——里程碑镜像要跳过,真实用户问题不受影响。
 */
export function isMainNodeId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(MAIN_NODE_ID_PREFIX)
}

/** 过程行 source(折叠 trace,插件自有 kind)。 */
export function mirrorSourceOf(_text: string): { kind: typeof MIRROR_SOURCE_KIND } {
  return { kind: MIRROR_SOURCE_KIND }
}

/** 里程碑主节点 source(展开气泡,kind:'user'——UI 只对它不折叠,见上方说明)。 */
export function mainNodeSourceOf(): { kind: typeof MAIN_NODE_SOURCE_KIND; readonly [MAIN_NODE_SOURCE_MARKER]: 'milestone' } {
  return { kind: MAIN_NODE_SOURCE_KIND, [MAIN_NODE_SOURCE_MARKER]: 'milestone' }
}

/**
 * 把一步结果写进对话区(真实 parent 会话才 append):
 *
 * - `mirror`:过程行,source.kind='plugin:dsh-session-enhance',
 *   UI 折叠为 trace(每方开写/全文摘要/缺段/停机切换/文档路径)。
 * - `mirrorMain`:里程碑(开题/每轮小结/终局总结/中止/失败),
 *   source.kind='user' + id 带 se-main- 前缀 + 文本带 ⚔ 辩论 前缀,
 *   UI 展开为正常气泡;resolveAuto/isMirrorNoise 按标记跳过,不污染问题提取。
 *
 * 两路都是 session.append('user/message', { surfaceOp: 'append' }):
 * 只是日志追加,不进 inbox(不触发模型 turn),但进 surface——
 * 后续模型 turn 会把这些行当上下文读到(与旧 mirror 同一语义,只是渲染不同)。
 * assistant/message 在空闲会话里写不进去(invariant 要求 open turn/step),
 * 所以 host 直写只能用 user/message。
 * 成功/失败都记数,不静默(面板可观测 mirrorCount/mirrorError)。
 */
export function appendMirror(parent: ParentAgent, session: DebateSession, text: string, main: boolean): void {
  if (!session.mirrorToChat) return
  try {
    const append = (parent.session as { append?: unknown }).append
    if (typeof append !== 'function') {
      session.mirrorError = 'no-append'
      return
    }
    // 里程碑主节点 id 带 se-main- 前缀:resolveAuto 靠它(以及 ⚔ 前缀)跳过镜像行,
    // 与过程行的 se-mirror- 前缀区分。id 含 session.id + 时间戳,多次重启不撞。
    const idPrefix = main ? MAIN_NODE_ID_PREFIX : 'se-mirror-'
    const id = `${idPrefix}${session.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    // 里程碑强制带 ⚔ 辩论 前缀(双保险:id 丢了只剩前缀也能识别)。
    const body = main && !text.startsWith('⚔ ') ? `⚔ 辩论:${text}` : text
    ;(append as (...args: unknown[]) => unknown).call(parent.session, 'user/message', {
      id,
      role: 'user',
      content: [{ type: 'text', text: body }],
      source: main ? mainNodeSourceOf() : mirrorSourceOf(text),
    }, { surfaceOp: 'append' })
    session.mirrorCount += 1
    session.mirrorError = null
  } catch (e) {
    session.mirrorError = e instanceof Error ? e.message : String(e)
  }
}

/** 过程行(trace,UI 折叠):谁在写、双方摘要、缺段、停机切换、文档路径。 */
export function mirror(parent: ParentAgent, session: DebateSession, text: string): void {
  appendMirror(parent, session, text, false)
}

/** 里程碑主节点(展开气泡):开题、每轮小结、终局总结、中止/失败。 */
export function mirrorMain(parent: ParentAgent, session: DebateSession, text: string): void {
  appendMirror(parent, session, text, true)
}

/** 秒级进度(只写内存,面板 2s 轮询即见,不用等模型)。 */
function setProgress(session: DebateSession, progress: string): void {
  session.progress = progress
  session.updatedAt = Date.now()
  session.flush?.()
}

/**
 * 收集版本对账事实(磁盘探针失败一律降级为 null,不抛:版本显示不该拖垮面板)。
 * `running` 来自构建期内联常量——**这是本进程真正在跑的代码版本**,不是磁盘现在的版本。
 * @internal 导出供版本真值集成测试用(直接打真实构建产物 + 真实磁盘 manifest)。
 */
export async function versionFacts(): Promise<VersionFacts> {
  const startedAtMs = Date.now() - Math.round(process.uptime() * 1000)
  let disk: string | null = null
  let bundleMtimeMs: number | null = null
  try {
    const fs = await import('node:fs') as unknown as {
      readFileSync(p: string | URL, enc: string): string
      statSync(p: string | URL): { mtimeMs: number }
    }
    try {
      const manifest = JSON.parse(fs.readFileSync(new URL('../dsh.plugin.json', import.meta.url), 'utf-8')) as { version?: unknown }
      disk = typeof manifest.version === 'string' ? manifest.version : null
    } catch { /* 读不到就不对比版本号,只看 mtime */ }
    try {
      bundleMtimeMs = fs.statSync(new URL('./index.js', import.meta.url)).mtimeMs
    } catch { /* vitest 从源码直跑时没有 lib/index.js */ }
  } catch { /* fs 不可用:只报 running,面板退化为"无对账" */ }
  return { running: BUILD_VERSION, disk, bundleMtimeMs, startedAtMs }
}

/**
 * 本轮焦点块(v4 焦点账本 + S13 定义锁存 + S15 已决账本):把上一轮挑战者自报的未决清单
 * 原样带进下一轮 prompt,外加两本账——已接受判据(锁了什么尺子) + 已决事项(定了什么结论)。
 * 清单为空 / 上一轮没提供(null)时不加清单约束,但两本账照样带(收尾轮清单空了,锁和结论还在)。
 * 锁存定义:从历史 accepted 轮里收"判据"行(挑战者 concession 里"接受…定义…"的写法),
 * 原样带进 prompt,挑战者只能挑战判据本身,不能悄悄换尺重算。
 * 已决事项同理:concession 里接受的非定义行,已决不得重开,除非给反例。
 */
export function focusBlockOf(session: DebateSession): string {
  const last = session.rounds[session.rounds.length - 1]
  const items = last?.pendingItems
  const defs = settledDefsOf(session)
  const settled = settledItemsOfSession(session)
  const base = ((!items || items.length === 0) && defs.length === 0 && settled.length === 0) ? '' : formatPendingFocus(items ?? [], defs, settled)
  const reasons = last?.metrics?.blockedByAudit ? (last.metrics.reasons ?? []) : []
  if (reasons.length === 0) return base
  const hint = [
    `审计补证要求(本轮优先):上一轮命中审计门(${reasons.join(', ')})。`,
    `- 只补可核验证据/出处/缺段,不要改写已锁存判据。`,
    `- 指针必须可定位;无法核验的写“待验证”,不得假装已证实。`,
    `- 若无新增证据,明确说明阻塞原因。`,
  ].join('\n')
  return [base, hint].filter((s) => s.trim() !== '').join('\n\n')
}

/**
 * 已接受判据收集(S13 定义锁存):从双方 transcript 的 concession 段里收
 * "接受…定义/口径/尺度/判据/判定线…"的行,去重后返回。
 * 只认 concession 段里的"接受"行,不碰正文——正文里的"接受①②"是让步,不是判据。
 * 上限见 SETTLED_DEFS_MAX(账本要短,先接受的先锁);80 字截断只动展示,
 * prompt 里仍是原文,不叫"非原样"(原样指语义不改写,不是字符数)。
 */
export function settledDefsOf(session: DebateSession): string[] {
  const defs: string[] = []
  const seen = new Set<string>()
  for (const e of session.transcript) {
    if (e.role !== 'challenger' && e.role !== 'builder') continue
    const m = e.text.match(/concession([\s\S]*?)(?=\n##\s|\nMODEL:|$)/i)
    if (!m) continue
    for (const line of m[1].split('\n')) {
      const t = line.trim().replace(/^[-*\d]+\s*[)）.、:：]?\s*/, '')
      if (!/接受/.test(t) || !/(定义|口径|尺子|尺度|判据|判定线)/.test(t)) continue
      const key = t.slice(0, 40)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      defs.push(t.length > 80 ? `${t.slice(0, 80)}…` : t)
      if (defs.length >= SETTLED_DEFS_MAX) return defs
    }
  }
  return defs
}

/** 已决事项条数上限:与判据账本同口径(账本要短,先接受的先记)。 */
export const SETTLED_ITEMS_MAX = 3

/**
 * 已决事项收集(S15 中间结论账本):concession 段里"接受…"但**不是**判据定义的行。
 * 三本账分工:未决清单=还要补什么;已接受判据=锁了什么尺子;已决事项=定了什么结论。
 * 线上实测:R16"轮=2h 人在场"、R18 两合取,两边都不收,下一轮 invisible,R19 换个角度重开。
 * 定义行归 settledDefsOf,不进这里(两本账不重账,判据见 debate.ts isSettledDefLine)。
 * 纯收集缝在 debate.ts(同名函数,收 transcript 数组);这里是 session 版,供 focusBlockOf 用。
 */
export function settledItemsOfSession(session: DebateSession): string[] {
  return settledItemsOf(session.transcript)
}

/**
 * 对话区镜像摘要(v4)。
 *
 * 实测动机(2026-10 跑局):旧行为把每一步全文原样 append 进用户会话,10 轮灌进
 * 10.9 万字(挑战者单轮 8000 字),对话区不可读、上下文被吃光。全文仍在 transcript
 * (面板逐段折叠看),镜像只留「结论摘要」前几行 + answer,够判断局势即可。
 */
export function chatDigest(text: string, maxLines = 3): string {
  const summary = sectionText(text, '结论摘要')
  const body = summary !== '' ? summary : text
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const head = lines.slice(0, maxLines).join('\n')
  const answer = parseAnswer(text)
  const tail = answer !== '' ? `\n→ 当前答案:${answer}` : ''
  return `${head}${tail}`
}

/** 会话区调试/可观测尾巴：失败或镜像异常时给出可定位信息（不影响正常路径）。 */
function debugTailOf(session: DebateSession): string {
  const parts: string[] = []
  if (session.errorRecord) parts.push(`error=${session.errorRecord.code}@${session.errorRecord.stage}`)
  if (session.mirrorError) parts.push(`mirrorError=${session.mirrorError}`)
  if (session.mirrorToChat === false) parts.push('mirrorToChat=false')
  if (parts.length === 0) return ''
  return `\n[调试] ${parts.join(' | ')}`
}

/** 轮次会话区摘要：给用户看的主信息（不是调试尾巴）。 */
function roundMirrorText(session: DebateSession, round: number): string {
  const rounds = Array.isArray((session as any).rounds) ? ((session as any).rounds as DebateRound[]) : []
  const transcript = Array.isArray((session as any).transcript) ? ((session as any).transcript as Array<{ role: string; round: number; text: string }>) : []
  const rec = rounds.find((r) => r.round === round) ?? rounds[rounds.length - 1]
  const b = [...transcript].reverse().find((e) => e.role === 'builder' && e.round === round)?.text ?? ''
  const c = [...transcript].reverse().find((e) => e.role === 'challenger' && e.round === round)?.text ?? ''
  const clip = (s: string, n: number): string => {
    const t = (s ?? '').replace(/\s+/g, ' ').trim()
    return t.length > n ? `${t.slice(0, n - 1)}…` : t
  }
  const pickPoints = (text: string): string[] => {
    const summary = sectionText(text, '结论摘要')
    const src = (summary !== '' ? summary : text).split('\n').map((l) => l.trim()).filter(Boolean)
    const out: string[] = []
    for (const line of src) {
      if (/^(主问题|判据|价值判断|agree|answer|待决清单)\s*[：:]/i.test(line)) continue
      if (/^[-*]\s*$/.test(line)) continue
      const clean = line.replace(/^[-*]\s*/, '').trim()
      if (!clean) continue
      out.push(clip(clean, 90))
      if (out.length >= 2) break
    }
    return out
  }
  const bAns = rec?.builderAnswer?.trim() || parseAnswer(b)
  const cAns = rec?.challengerAnswer?.trim() || parseAnswer(c)
  const bPts = pickPoints(b)
  const cPts = pickPoints(c)
  const pending = rec?.pendingItems ?? []
  const audit = rec?.metrics?.blockedByAudit ? `审计阻断(${(rec.metrics.reasons ?? []).join(',')})` : '审计通过'
  const agree = rec?.builderAgree && rec?.challengerAgree ? '双方都同意当前答案' : (rec?.builderAgree || rec?.challengerAgree ? '仅一方表示同意' : '双方仍未达成一致')
  const maxRounds = (session as any)?.config?.maxRounds
  const lines: string[] = []
  lines.push(`📍 第 ${round}${typeof maxRounds === 'number' ? `/${maxRounds}` : ''} 轮小结`)
  if (rec) lines.push(`- 判定：${holdRoundLineOf(rec)}`)
  lines.push(`- 状态：${agree}；${audit}`)
  lines.push(`- 建构者立场：${clip(bAns || '(未提取到明确答案)', 120)}`)
  for (const p of bPts) lines.push(`  - ${p}`)
  lines.push(`- 挑战者立场：${clip(cAns || '(未提取到明确答案)', 120)}`)
  for (const p of cPts) lines.push(`  - ${p}`)
  if (pending.length > 0) lines.push(`- 未决项(${pending.length})：${pending.slice(0, 3).map((x) => clip(x, 40)).join('；')}${pending.length > 3 ? '…' : ''}`)
  else lines.push('- 未决项：无（或未显式列出）')
  if (bAns && cAns && normalizeAnswer(bAns) === normalizeAnswer(cAns)) lines.push('- 当前答案一致性：两边答案文本一致（仍需看停机门控是否真正收敛）')
  return lines.join('\n')
}

/**
 * 收尾陈述包装(v4):辩论结束后贴进对话区的最终消息。
 * 自足可读:不依赖面板也能看懂结论/分歧/下一步;完整地图指向面板,不再灌一遍。
 */
export function finalStatement(question: string, decision: string, stopText?: string): string {
  const body = decision.startsWith('##') ? decision : `## ${DECISION_SECTION}\n${decision}`
  return [
    `⚔ 辩论结束 · 结论${stopText !== undefined && stopText !== '' ? `（${stopText}）` : ''}`,
    ``,
    `问题:${question}`,
    ``,
    body,
    ``,
    `---`,
    `完整成果地图(五件套:视角/论证/依据/分歧/缺口)在辩论面板里看;需要贴给别人时点面板里的「复制成果地图」。`,
  ].join('\n')
}

/** @internal 内存单表(供单元测试调整),不构成公开 API。 */
export const sessions = new Map<string, DebateSession>()
let seq = 0

function newId(): string {
  seq += 1
  return `se-${Date.now().toString(36)}-${seq}`
}

// ───────────────────────── 持久化:整局记录 + 结论文档(ADR-0019) ─────────────────────────
//
// 两条独立的耐久化路径,各自的理由不同:
// - 整局记录进 ctx.storage 的 KV 单元 → 宿主重启后旧局仍打得开(修 unknown-id);
// - 结论文档写进目标工作区 .debate/ → 给人和未来的 agent 一个有地址的产物,压缩吃不掉它。
//
// **刻意不 import `@deepseek-ai/dsh-storage`**:插件自己 node_modules 里那份是 0.1.1-rc.2,
// 宿主实际跑的是 0.2.0-rc.2(实测两版本并存)。拿旧包的类型去喂新实现是埋雷,所以只按
// 文档化的成员做鸭子类型;少一个成员就整体降级为"不持久化",绝不让插件加载失败。

/** KV 单元的最小结构面(见 dsh-storage 的 backend 约定)。 */
interface KvUnitLike {
  loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }>
  putRecord(table: string, key: string, value: unknown): Promise<void>
  close(): Promise<void>
}

/** 存储枢纽的最小结构面。 */
interface StorageHubLike {
  backend?: { get(name: string): { kv?: { open(descriptor: unknown): Promise<KvUnitLike> } } | undefined }
}

/** 后端注册名:base 组合包里 `storage-domain` 的 config 就是 `backend: json`。 */
const STORAGE_BACKEND = 'json'

let store: KvUnitLike | null = null
/** 试过一次就不再重试:不可用是配置事实,不是瞬时故障,别让每轮都白等一次失败。 */
let storeTried = false
let storeError: string | null = null

/**
 * 懒开存储单元并缓存。
 * 单元名用 `dsh_debate`(下划线)——`UNIT_NAME_RE` 是 `/^[a-z][a-z0-9_]*$/`,连字符非法(实测)。
 * 用 `per-record` 布局:一局一条文档,每轮保存只重写这一局,不连带整表。
 */
async function openStore(ctx: Context): Promise<KvUnitLike | null> {
  if (store !== null) return store
  if (storeTried) return null
  storeTried = true
  try {
    const hub = ctx.get('storage') as unknown as StorageHubLike | undefined
    const kv = hub?.backend?.get(STORAGE_BACKEND)?.kv
    if (!kv) { storeError = 'storage-unavailable'; return null }
    store = await kv.open({
      name: STORAGE_UNIT,
      version: 1,
      tables: [STORAGE_TABLE],
      hasGlobal: false,
      layout: 'per-record',
    })
    storeError = null
    return store
  } catch (e) {
    storeError = e instanceof Error ? e.message : String(e)
    return null
  }
}

/**
 * 落盘一局。**永不抛**:一局跑成功的辩论不能因为写盘失败变成失败。
 * 但也绝不静默——原因记在 session.persistError 上,面板可观测(与 mirror 同一原则)。
 */
async function persist(ctx: Context, session: DebateSession): Promise<void> {
  const unit = await openStore(ctx)
  if (unit === null) { session.persistError = storeError ?? 'storage-unavailable'; return }
  let lastErr: unknown = null
  // Windows 下临时文件 rename 偶发 EPERM(杀软/索引器或另一进程短暂占用),短退避重试。
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await unit.putRecord(STORAGE_TABLE, session.id, toRecord(session))
      session.persistError = null
      return
    } catch (e) {
      lastErr = e
      const msg = String(e)
      if (attempt < 2 && /EPERM|EACCES|EBUSY/i.test(msg)) {
        await new Promise((resolve) => setTimeout(resolve, 80 * (attempt + 1)))
        continue
      }
      break
    }
  }
  session.persistError = lastErr instanceof Error ? lastErr.message : String(lastErr)
}

/**
 * 落盘调度:合并写入。
 * pushEntry/setProgress 都在同步回调里,不能 await;同一局同时只允许一个写在飞,
 * 期间的新请求只置脏标记,写完后若脏再写一次。落后最多一次写入,不会积压成队列。
 */
const persisting = new Map<string, boolean>()
const persistDirty = new Map<string, boolean>()

function schedulePersist(ctx: Context, session: DebateSession): void {
  if (persisting.get(session.id) === true) { persistDirty.set(session.id, true); return }
  persisting.set(session.id, true)
  void (async () => {
    try {
      do {
        persistDirty.set(session.id, false)
        await persist(ctx, session)
      } while (persistDirty.get(session.id) === true)
    } finally {
      persisting.delete(session.id)
      persistDirty.delete(session.id)
    }
  })()
}

/**
 * 把一台 KV 单元里的记录装回内存单表。
 * 逐条独立:`fromRecord` 返回 null 的坏记录跳过,不拖垮整张表。
 * 上次记 running 的,说明进程是半途消失的——标成 stopped 并说清原因,
 * 因为"面板显示还在跑、实际永远不动"比"显示已中断"更糟。
 * @returns 实际恢复的局数。
 */
async function loadPersisted(ctx: Context): Promise<number> {
  const unit = await openStore(ctx)
  if (unit === null) return 0
  try {
    const { tables } = await unit.loadAll()
    const rows = tables[STORAGE_TABLE] ?? {}
    let n = 0
    for (const raw of Object.values(rows)) {
      const rec = fromRecord(raw)
      if (rec === null) continue
      const fixed = markInterrupted(rec, '宿主重启,本局已中断(记录已从磁盘恢复,可查看结论)')
      const restored: DebateSession = {
        id: fixed.id,
        config: fixed.config,
        status: fixed.status,
        round: fixed.round,
        transcript: fixed.transcript,
        map: fixed.map,
        mapText: fixed.mapText,
        error: fixed.error,
        errorRecord: fixed.errorRecord ?? null,
        createdAt: fixed.createdAt,
        updatedAt: fixed.updatedAt,
        // 恢复的局没有活着的 parent,也没有在写的流:镜像/直播这两个进程内概念一律按关闭处理。
        mirrorToChat: false,
        progress: fixed.progress,
        mirrorCount: fixed.mirrorCount,
        mirrorError: fixed.mirrorError,
        parentSid: fixed.parentSid,
        stopReason: fixed.stopReason,
        rounds: fixed.rounds,
        mode: fixed.mode,
        residentError: fixed.residentError,
        cageNote: fixed.cageNote ?? null,
        interruptedAt: fixed.interruptedAt ?? null,
        parentBusy: fixed.parentBusy ?? null,
        placeholderRaised: fixed.placeholderRaised,
        streaming: {},
        decisionSummary: fixed.decisionSummary,
        reportRel: fixed.reportRel,
        persistError: null,
        reportError: null,
        sweepError: null,
        sweptSessions: [],
        restored: true,
      }
      restored.flush = () => schedulePersist(ctx, restored)
      sessions.set(restored.id, restored)
      n += 1
    }
    return n
  } catch (e) {
    storeError = e instanceof Error ? e.message : String(e)
    return 0
  }
}

/**
 * 停机原因的人话口径(结论文档用)。
 * 与面板/对话区同一份说法——同一件事在三个地方出现三种措辞,读的人就要重新对一遍。
 */
export function stopReasonText(session: DebateSession): string {
  const r = session.stopReason
  const n = session.rounds.length
  // 上限处一致算 convergence(判据真实),但说法必须标出"压线":
  // 用户要评估的是"轮数给得合不合理",一句"共识收敛"会让他以为提前谈完了。
  const cap = convergedAtCap(r, session.rounds, session.config.maxRounds)
  if (r === null) return session.status === 'done' ? '无(未记录)' : '未停机'
  if (r === 'convergence') {
    return cap
      ? `压线共识(第 ${n} 轮一致,但上限就是 ${session.config.maxRounds} 轮:谈满了才收,不是提前收敛)`
      : `共识收敛(第 ${n} 轮双方 agree 同一答案)`
  }
  if (r === 'framework_aligned') return `框架一致(第 ${n} 轮双方 agree 同一答案,但未过最小轮次/门控,待验证)`
  if (r === 'saturation') {
    return (session.rounds[n - 1]?.pendingItems?.length ?? 0) > 0
      ? `焦点停滞(第 ${n} 轮起未决清单连续两轮没变)`
      : `覆盖饱和(第 ${n} 轮无新增视角/缺口/状态变化)`
  }
  if (r === 'evidence_insufficient') return `证据不足(第 ${n} 轮审计/证据门未过,停止继续辩论)`
  if (r === 'maxRounds') return `跑满上限(${session.config.maxRounds} 轮)`
  return `手动跳制图(第 ${n} 轮后)`
}

/**
 * 写结论文档(ADR-0019)。**先落盘再报路径**——路径先说出口而文件没写成,比不报更糟。
 * @returns 相对工作区的路径;失败返回 null 并把原因记在 session.reportError。
 */
async function writeReport(session: DebateSession): Promise<string | null> {
  const cwd = session.config.targetCwd
  if (cwd === undefined || cwd === '') { session.reportError = 'no-target-cwd'; return null }
  try {
    const fs = await import('node:fs') as unknown as {
      mkdirSync(p: string, o: { recursive: boolean }): void
      writeFileSync(p: string, data: string, enc: string): void
    }
    const path = await import('node:path') as unknown as { join(...p: string[]): string; dirname(p: string): string }
    const auto = session.config.auto
    const rel = reportRelPath(session.createdAt, auto?.question ?? '', session.id)
    const abs = path.join(cwd, rel)
    const gates = evaluateStopGates(session.rounds, session.config.maxRounds)
    const text = renderReport({
      id: session.id,
      question: auto?.question ?? '',
      questionType: auto?.questionType ?? '',
      lenses: auto?.lenses ?? [],
      targetCwd: cwd,
      createdAt: session.createdAt,
      finishedAt: Date.now(),
      status: session.status,
      error: session.error,
      errorRecord: session.errorRecord ?? null,
      stopReason: session.stopReason,
      maxRounds: session.config.maxRounds,
      decisionSummary: session.decisionSummary,
      mapText: session.mapText,
      rounds: session.rounds,
      transcript: session.transcript,
      generator: `dsh-session-enhance v${BUILD_VERSION}`,
      stopText: stopReasonText(session),
      stage: computeDebateStage(session.rounds, session.status),
      unmetGates: gates.unmet,
      gapSpans: gapSpansOf(session),
    })
    // 目录可能还不存在(targetCwd 建单时只校验过存在性,.debate 未必有)。
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text, 'utf-8')
    session.reportRel = rel
    session.reportError = null
    return rel
  } catch (e) {
    session.reportError = e instanceof Error ? e.message : String(e)
    return null
  }
}

async function readJsonBody(req: DebateHttpRequest): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of req) raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8')
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function writeJson(res: DebateHttpResponse, value: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
  res.end(JSON.stringify(value))
}

/** 最大交锋轮数上限:10 轮题刚好压线(S10/S11 实测),超 20 未收敛多半真谈不拢。 */
export const MAX_ROUNDS_CAP = 20

/** 校验面板传来的配置(v0.2:只收三模型+轮数+裁判,问题/题型/lens/背景执行时自动)。 */
export function normalizeConfig(body: Record<string, unknown>): { config: DebateConfig } | { error: string } {
  const str = (v: unknown, fb: string): string => (typeof v === 'string' && v.trim() !== '' ? v : fb)
  const route = (v: unknown, fb: { provider: string; model: string }): { provider: string; model: string } => {
    if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return { provider: str(o.provider, fb.provider), model: str(o.model, fb.model) }
    }
    return { ...fb }
  }
  const maxRoundsRaw = Number(body.maxRounds ?? DEFAULT_CONFIG.maxRounds)
  const floored = Number.isFinite(maxRoundsRaw) ? Math.max(1, Math.floor(maxRoundsRaw)) : DEFAULT_CONFIG.maxRounds
  // 钳制要留痕:用户填 30,面板不能一边显示 30 一边跑 20(线上实测:填 20 静默跑 10)。
  const maxRounds = Math.min(MAX_ROUNDS_CAP, floored)
  const note = floored > MAX_ROUNDS_CAP ? `轮数 ${floored} 已按上限 ${MAX_ROUNDS_CAP} 钳制(超 20 轮未收敛多半真谈不拢)` : undefined
  if (body.methodology !== undefined && !isMethodologyId(body.methodology)) {
    return { error: `unsupported-methodology: ${String(body.methodology)}` }
  }
  // 裁判已从 interface 移除(ADR-0002:默认关且无实现,留着就是死配置);面板也不传。
  // targetCwd:评审别家工程时填(空=沿用发起会话 cwd);建单即校验存在性,fail fast。
  const targetCwd = typeof body.targetCwd === 'string' ? body.targetCwd.trim() : ''
  const cfg: DebateConfig = {
    builder: route(body.builder, DEFAULT_CONFIG.builder),
    challenger: route(body.challenger, DEFAULT_CONFIG.challenger),
    synthesizer: route(body.synthesizer, DEFAULT_CONFIG.synthesizer),
    maxRounds,
    methodology: isMethodologyId(body.methodology) ? body.methodology : DEFAULT_CONFIG.methodology,
    ...(note !== undefined ? { note } : {}),
    ...(targetCwd !== '' ? { targetCwd } : {}),
  }
  return { config: cfg }
}

/**
 * 执行时自动判断:从 parent 会话提炼问题/题型/lens/背景。
 * hint 为触发语里模型转述的用户意图(可空);hint 为空则取最近一条 user 消息当问题。
 * hint 是承接语(只有指代、没有实质问题,如"就以上问题继续辩论")则视为无 hint:
 * question 本该是对用户意图理解后的清晰描述,不是一句指代(S15)。
 */
/** 同步基线解析(纯函数):AI 提炼是 runHostDebate 里的可选增强层。 */
export function resolveAuto(events: { type: string; data?: unknown }[], hint: string): NonNullable<DebateConfig['auto']> {
  // 机器生成的 hold 控制语绝不能当问题,也不送进 AI 提炼。
  const cleanHint = isHoldControlText(hint) ? '' : hint.trim()
  const usableHint = isContinuationHint(cleanHint) ? '' : cleanHint
  const question = usableHint !== '' ? usableHint : lastUserText(events)
  const { questionType, lenses } = classifyQuestion(question)
  const context = extractSessionContext(events)
  return { question, questionType, lenses, context }
}

/**
 * 开局论题解析:承接语优先回落到历史里的具体问题;历史读不到时用用户面板里的
 * hint 兜底,绝不把已输入的问题判成 empty-question(2026-12-30 实测 bug)。
 */
export function resolveStartQuestion(events: { type: string; data?: unknown }[], hint: string): NonNullable<DebateConfig['auto']> {
  const baseAuto = resolveAuto(events, hint)
  if (baseAuto.question !== '' || hint.trim() === '') return baseAuto
  const question = hint.trim()
  const { questionType, lenses } = classifyQuestion(question)
  return { ...baseAuto, question, questionType, lenses }
}

/**
 * 按真实会话 id 从宿主读事件流(与 readParentEvents 同形)。
 * 三级回退:
 *  1) 活体 ctx.sessions.get(sid).snapshotEvents(0) — DSH 0.4 SessionStore 直接就是 store;
 *  2) 兼容包一层 `store` 或 `{ session }` 的桩;
 *  3) 冷归档会话:ctx.sessionPersistence.open(sid,'read').read() — 当前 Web 会话大多已归档,
 *     ctx.sessions.list() 不含它们,只有持久化层还留着完整事件日志。
 * 取不到/异常一律返回 []。
 */
export async function readSessionEventsById(ctx: unknown, sid: string): Promise<{ type: string; data?: unknown }[]> {
  if (sid === '') return []
  const get = (ctx as { get?: (name: string) => unknown } | undefined)?.get
  try {
    const ss = typeof get === 'function' ? get.call(ctx, 'sessions') : undefined
    const storeLike = ss !== null && typeof ss === 'object' && 'store' in ss && (ss as { store?: unknown }).store
      ? (ss as { store: unknown }).store
      : ss
    const rec = (storeLike as { get?: (k: string) => unknown } | undefined)?.get?.(sid) as
      | { session?: { snapshotEvents?: (from?: number) => unknown }; snapshotEvents?: (from?: number) => unknown }
      | undefined
    // ctx.sessions.get(id) 直接是 Session;包装层才返回 { session }。
    const target = typeof rec?.snapshotEvents === 'function' ? rec : rec?.session
    const snap = target?.snapshotEvents
    if (typeof snap === 'function') {
      const evs = snap.call(target, 0)
      if (Array.isArray(evs) && evs.length > 0) return evs as { type: string; data?: unknown }[]
    }
  } catch { /* 活体读不到,试持久化层 */ }
  try {
    const sp = typeof get === 'function' ? get.call(ctx, 'sessionPersistence') as {
      open?: (id: string, access: 'read') => Promise<{
        read?: () => Promise<{ events?: unknown }>
        close?: () => Promise<void>
      }>
    } | undefined : undefined
    const handle = await sp?.open?.(sid, 'read')
    if (!handle) return []
    try {
      const res = await handle.read?.()
      return Array.isArray(res?.events) ? res.events as { type: string; data?: unknown }[] : []
    } finally {
      await handle.close?.()
    }
  } catch {
    return []
  }
}

/**
 * 混合式指代消解(ADR-0044):只在 needsQuestionRefinement 触发时花一次 AI one-shot,
 * 正常自包含问题零额外开销。模型失败/超时/输出不合规一律回退同步解析结果。
 */
export async function refineQuestionWithAi(input: {
  auto: NonNullable<DebateConfig['auto']>
  hint: string
  subagents: SubagentsLike
  parent: ParentAgent
  sessionId: string
  route: { provider: string; model: string }
  signal: AbortSignal
  /** 显式优化时即使不像指代也允许 AI 润色/澄清;启动链路不传此位。 */
  force?: boolean
}): Promise<NonNullable<DebateConfig['auto']>> {
  const { auto, hint, subagents, parent, sessionId, route, signal, force = false } = input
  if (isHoldControlText(hint)) return auto
  const candidate = hint.trim() !== '' ? hint.trim() : auto.question
  if (!force && !needsQuestionRefinement(candidate) || signal.aborted) return auto
  const prompt = buildQuestionRefinePrompt({ candidate, context: auto.context, fallbackQuestion: auto.question })
  // 提炼用独立短超时(20s):这是启动前的增强调用,不能跟着 6min 的辩论步长一起挂住。
  const refineSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
  let raw = ''
  try {
    raw = await askSubagent(subagents, parent, sessionId, 'builder', prompt, route, refineSignal)
  } catch (e) {
    if (force) throw e
    // 非显式路径(保留给未来自动触发)才是增强,失败回落。
    return auto
  }
  const refined = validateRefinedQuestion(raw, candidate)
  if (refined === null || refined === candidate) {
    if (force) return { ...auto, question: '' }
    return auto
  }
  const { questionType, lenses } = classifyQuestion(refined)
  return { ...auto, question: refined, questionType, lenses }
}

/** 取最近一条 user 消息文本(触发语/镜像/里程碑主节点除外,新旧前缀都过滤)。 */
function lastUserText(events: { type: string; data?: unknown }[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev.type !== 'user/message') continue
    // 里程碑主节点 source.kind='user'(v0.15),UI 要它展开,这里按 id 前缀排除,
    // 与 isMirrorNoise 文本前缀双保险,绝不把开题/轮次小结当新辩题。
    const data = ev.data as { id?: unknown } | undefined
    // hold 拉起语(id 带 se-hold- 前缀)是系统注入的占位指令,绝不能当辩题。
    if (typeof data?.id === 'string' && data.id.startsWith('se-hold-')) continue
    if (isMainNodeId(data?.id)) continue
    let t = looseText(ev.data).trim()
    // system-reminder 是宿主注入的时间/环境提示,不是用户问题;剥掉后再判断。
    t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').trim()
    // 镜像噪声口径与 debate.ts 同源(isMirrorNoise):onSide 标题 `**交锋…` 等新镜像前缀一律过滤。
    if (t === '' || isMirrorNoise(t) || isContinuationHint(t) || /^(?:(?:那请)?继续(?:处理|吧)?|好|好的|收到|嗯|明白|了解|确认|ok|okay)(?:[，,、\s]*(?:(?:我)?(?:继续(?:处理|吧)?|处理)|收到|好的?))*[。！!，,\s]*$/i.test(t)) continue
    // 明显的测试/闲聊噪声不当辩题(短且无问号/实质判断词)。
    if (t.length <= 12 && !/[?？吗呢]|选|比|该|要不要|为什么|怎么|如何|是否/.test(t)) continue
    return t
  }
  return ''
}

/** 结构化防御的消息文本提取(与 debate.ts 内 extractSessionContext 同源,host 侧轻量拷贝)。 */
function looseText(data: unknown): string {
  if (typeof data === 'string') return data
  if (data === null || typeof data !== 'object') return ''
  const m = data as Record<string, unknown>
  const cand = m.message ?? m.content ?? m.text ?? m.body
  if (typeof cand === 'string') return cand
  if (Array.isArray(cand)) {
    return cand
      .filter((b): b is Record<string, unknown> => b !== null && typeof b === 'object')
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n')
  }
  if (cand !== undefined) return looseText(cand)
  return ''
}

/** live Agent 注册表最小面:host 直驱时按 sessionId 取 parent,取不到则自建。 */
/** fork 种子事件面(自实现 buildForkSeed 的输入输出同形,不引宿主内部包)。 */
export interface SeedEvent {
  type: string
  seq?: number
  time?: number
  data?: unknown
}

/**
 * fork 种子自实现(照抄 dsh-session/fork.ts buildForkSeed,不引宿主内部包):
 * 切源事件 inclusive 前缀 + session/end-seed 标记,再补开尾 turn 的 forked closer
 * (openTurnClosers 同形:turn/start 未配对 turn/end 即开尾,补 tool 回收结果 + step/end + turn/end;
 * 开尾 turn 由新会话自然收敛不成立——种子里的开 turn 会污染新会话首 turn 边界,必须闭合)。
 */
export function buildDebateForkSeed(
  events: SeedEvent[],
  boundary: number,
): SeedEvent[] {
  const prefix = events.slice(0, boundary + 1)
  const last = events[boundary]
  const at = last?.time ?? Date.now()
  const seqBase = (typeof last?.seq === 'number' ? last.seq : boundary) + 1
  const out: SeedEvent[] = [...prefix]
  out.push({ type: 'session/end-seed', seq: seqBase, time: at, data: { inherited: true } })
  // 开尾检测:最后一个 turn/start 之后有没有配对的 turn/end。
  let openTurn: unknown = null
  let openStep: unknown = null
  for (const e of prefix) {
    if (e.type === 'turn/start') { openTurn = (e.data as { turn?: unknown } | undefined)?.turn ?? true; openStep = null }
    else if (e.type === 'turn/end') { openTurn = null; openStep = null }
    else if (e.type === 'step/start') { openStep = (e.data as { step?: unknown } | undefined)?.step ?? true }
    else if (e.type === 'step/end') { openStep = null }
  }
  let seq = seqBase + 1
  if (openTurn !== null) {
    if (openStep !== null) {
      out.push({ type: 'step/end', seq: seq++, time: at, data: { turn: openTurn, step: openStep } })
    }
    out.push({ type: 'turn/end', seq: seq++, time: at, data: { turn: openTurn, reason: { kind: 'forked' } } })
  }
  return out
}

/** 单线交替载体:分叉会话 = 可直接 driveResidentTurn 的 ResidentAgent + 会话 id + dispose。 */
export interface SingleThread {
  readonly sessionId: string
  readonly agent: ResidentAgent
  dispose(): Promise<void>
}

/**
 * 单线分叉创建:从发起会话 fork 一个子会话当交替线(种子=发起会话当前上下文)。
 * 照抄原生 fork 链:seed + inheritedEventCount + meta(parentSession/isSeeded=true)
 * + agentOptions(发起会话当前模型,单模型双角色:agentDefaultModel.currentSelection,
 * 与 fork 链同源;拿不到则不带,让 preset 默认模型接管) + setup(join preset 生成)。
 * cwd 三级:显式目标工作区 > 发起会话 cwd > 进程目录(与 createResidentPair 同序)。
 * 展示层血统与常驻对齐:origin=subagent,让侧边栏归进 parent 的 subagentCatalog,
 * 不再堆"同名未分组会话"(草稿会话仍可通过 subagentCatalog/诊断找到,收尾照旧清扫)。
 */
export async function createSingleThread(
  ctx: Context,
  agents: AgentsLike,
  parent: ParentAgent,
  debateId: string,
  signal: AbortSignal,
  targetCwd?: string,
): Promise<SingleThread> {
  const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
  const presets = get('agentPresets') as AgentPresetsLike | undefined
  const presetId = presets?.defaultId ?? null
  const parentCtx = (parent as any)?.ctx as unknown | undefined
  const inheritCwd = (parent as any)?.session?.header?.cwd as string | undefined
  const cwd = targetCwd !== undefined && targetCwd !== '' ? targetCwd
    : inheritCwd !== undefined && inheritCwd !== '' ? inheritCwd : process.cwd()
  // 种子:发起会话当前事件前缀(全量,boundary=末尾)。
  const sourceEvents = readParentEvents(parent) as SeedEvent[]
  const boundary = sourceEvents.length - 1
  const seed = boundary >= 0 ? buildDebateForkSeed(sourceEvents, boundary) : undefined
  const sessionId = `${debateId}-single`
  // 模型锁定:单线是单模型双角色,分叉跑发起会话当前模型(与 fork 链同源)。
  let agentOptions: { provider: string; model: string } | undefined
  try {
    const dm = get('agentDefaultModel') as { currentSelection?: () => { provider: string; model: string } } | undefined
    const sel = dm?.currentSelection?.()
    if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string') {
      agentOptions = { provider: sel.provider, model: sel.model }
    }
  } catch { /* 拿不到则不带,让 preset 默认模型接管 */ }
  const handle = await agents.create({
    sessionId,
    parentAgent: parent,
    meta: {
      cwd,
      parentSession: parent.session.id,
      isSeeded: true,
      // 展示层血统(与常驻对齐):origin=subagent 让侧边栏归进 parent 的 subagentCatalog,
      // 不再堆一条"同名未分组会话"(2026-10-30 实测:缺它分叉裸奔进未分组)。
      origin: 'subagent',
      ...(presetId !== null && presetId !== '' ? { agentPreset: presetId } : {}),
    },
    ...(seed ? { seed, inheritedEventCount: boundary + 1 } : {}),
    ...(agentOptions ? { agentOptions } : {}),
    setup: async (agentCtx: unknown) => {
      try {
        if (presets?.composeFrom && parentCtx) {
          presets.composeFrom(agentCtx, parentCtx)
        } else if (presets && presetId !== null && presetId !== '') {
          await presets.mount(agentCtx, presetId)
        }
      } catch { /* join 失败不拦创建 */ }
      try {
        (agentCtx as ResidentSetupCtx).systemPrompt.context({
          name: 'subagent:delegation',
          order: (agentCtx as ResidentSetupCtx).systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
          text: SUBAGENT_DELEGATION_CONTEXT,
        })
      } catch { /* 上下文挂不上不拦创建 */ }
    },
  })
  const agent = handle.agent as ResidentAgent
  return { sessionId, agent, dispose: handle.dispose }
}

/**
 * 单线分叉落盘清扫(辩论结束四步收尾的后三步,文档已落盘之后才调,顺序不能反)。
 * 临时会话+文档存档:分叉是计算草稿纸,结论全在文档里,盘文件不留。
 * 只删 `se-<debateId>-single` 一个确定性 id,不碰别的(卡死前缀,不误删)。
 * ① detach:从 workspace 注册表摘引用(分叉建时可能已挂进去,幂等空跑居多)
 * ② rm:删会话目录(宿主无删会话 API,插件跑在宿主进程里直接走文件系统)
 * 失败只留痕不抛:清扫失败不掩盖辩论结果,只记 session.sweepError。
 */
export async function sweepSingleThread(
  ctx: Context,
  debateId: string,
): Promise<{ detached: string[]; removed: string[]; errors: string[] }> {
  const detached: string[] = []
  const removed: string[] = []
  const errors: string[] = []
  const sid = `${debateId}-single`
  const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
  try {
    const registry = get('workspaceRegistry') as
      | { list(): Array<{ detachSession(sid: string): Promise<void> }> }
      | undefined
    if (registry) {
      for (const ws of registry.list()) {
        try { await ws.detachSession(sid); detached.push(sid) } catch (e) {
          errors.push(`detach ${sid}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }
  } catch (e) {
    errors.push(`registry: ${e instanceof Error ? e.message : String(e)}`)
  }
  try {
    const persistence = get('sessionPersistence') as
      | { locate(meta: { cwd?: string; id: string }): { path: string } }
      | undefined
    if (persistence) {
      try {
        const ss = get('sessions') as unknown as
          | { store?: { get?: (k: string) => { session?: { header?: { cwd?: string } } } } }
          | undefined
        const header = ss?.store?.get?.(sid)?.session?.header
          ?? (get('agents') as { get(id: string): { session?: { header?: { cwd?: string } } } | undefined } | undefined)?.get(sid)?.session?.header
        const { path } = persistence.locate({ cwd: header?.cwd, id: sid })
        const { dirname } = await import('node:path')
        await rm(dirname(path), { recursive: true, force: true })
        removed.push(sid)
      } catch (e) {
        errors.push(`rm ${sid}: ${e instanceof Error ? e.message : String(e)}`)
      }
    } else {
      errors.push('sessionPersistence unavailable')
    }
  } catch (e) {
    errors.push(`locate: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { detached, removed, errors }
}

/** 常驻辩手对:整场存活,host 在两者之间交棒(handoff)。(面已迁 host/types,重导出见顶。) */

/** 每场辩论的中止器(stop 路由 abort,后台任务退出)。 */
const controllers = new Map<string, AbortController>()

/**
 * @internal 测试缝:给单测往中止表里放/取控制器,断言双停链"前台 abort → 后台 abort"。
 * 生产路由只调 set/delete;不构成公开 API。
 */
export const __testControllers = {
  set(id: string, ctl: AbortController): void { controllers.set(id, ctl) },
  get(id: string): AbortController | undefined { return controllers.get(id) },
  delete(id: string): void { controllers.delete(id) },
}

/**
 * 前台占位 hold 等待表(ADR-0027):sessionId → settlement 时 resolve 的回调集合。
 * hold execute 在这里挂起;runHostDebate 的 try/catch/finally 落定处统一唤醒。
 * 用户点停 → tool abort 会打断挂起的 execute(宿主行为),execute 侧 abort 后台任务(双停)。
 */
const holdWaiters = new Map<string, Set<() => void>>()

/**
 * hold 等待的轮次水位(ADR-0027 按轮唤醒):模型调 hold 时带上"已见轮次",
 * 后台每完成一轮(开题=0,交锋=Rn,终局落定)就唤醒一次,模型发一条本轮小结
 * (assistant 身份,自然留在会话区当主节点),再调 hold 等下一轮。
 * 细节仍走 mirror(轨迹区折叠),各得其所。
 * 水位语义:waitRoundWins/settledRoundWin 记录"已结算到哪",只增不减;
 * hold 返回 done-now 仅当整局落定(running=false),否则返回 round.
 */
export type HoldWaitKind = { settled: true } | { settled: false; round: number; opening: boolean }

export function holdSettledRoundOf(session: { status: DebateStatus; round: number }): number {
  // 落定局水位记到 Infinity:任何 waitRound 都已达,hold 直接走结算文案。
  if (session.status !== 'running') return Number.POSITIVE_INFINITY
  return session.round
}

/** hold 挂起:session 还在 running 就等 settlement;已落定直接过(纯等待,不做论证)。
 * waitRound:模型"已见轮次"(开题前=-1,开题=0,Rn=n)。后台水位已超过它即直接过,
 * 否则挂起等下一轮完成/终局落定。终局落定一律唤醒(结算文案自我收尾)。
 */
export function waitForDebateSettlement(sessionId: string, signal: AbortSignal, waitRound?: number): Promise<HoldWaitKind> {
  const session = sessions.get(sessionId)
  if (!session || shouldHoldResolve(session.status)) return Promise.resolve({ settled: true })
  const seen = typeof waitRound === 'number' && Number.isFinite(waitRound) ? waitRound : -1
  const settledRound = holdSettledRoundOf(session)
  // 开题完成(round 0) / 交锋轮完成(round n)都算进展:水位已超已见即过。
  if (settledRound > seen) return Promise.resolve({ settled: false, round: settledRound, opening: settledRound === 0 })
  return new Promise<HoldWaitKind>((resolve, reject) => {
    if (signal.aborted) { reject(new Error('aborted')); return }
    let set = holdWaiters.get(sessionId)
    if (!set) { set = new Set(); holdWaiters.set(sessionId, set) }
    const done = (): void => {
      signal.removeEventListener('abort', onAbort)
      set!.delete(done)
      if (set!.size === 0) holdWaiters.delete(sessionId)
      const s = sessions.get(sessionId)
      if (!s || shouldHoldResolve(s.status)) { resolve({ settled: true }); return }
      const r = holdSettledRoundOf(s)
      resolve({ settled: false, round: r, opening: r === 0 })
    }
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      set!.delete(done)
      if (set!.size === 0) holdWaiters.delete(sessionId)
      reject(new Error('aborted'))
    }
    set.add(done)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 唤醒某局的全部 hold 等待者(后台 settlement 处调用,不判状态——落定即唤醒)。 */
export function notifyHoldSettled(sessionId: string): number {
  const set = holdWaiters.get(sessionId)
  if (!set || set.size === 0) return 0
  const waiters = [...set]
  holdWaiters.delete(sessionId)
  for (const w of waiters) { try { w() } catch { /* 唤醒失败不拦收尾 */ } }
  return waiters.length
}

/**
 * hold 工具本体(ADR-0027,注册包装薄转调,单测直测本函数)。
 * 按轮唤醒:running 时挂起等下一轮完成/终局落定;已落定直接回结算文案。
 * waitRound(可选):模型"已见轮次"(开题前=-1,开题=0,Rn=n),缺省 -1。
 * 后台水位已超过已见即直接返回该轮小结,不挂起——模型循环调用即得
 * 每轮一条主节点(assistant 身份,留在会话区),终局拿结算文案收尾。
 * exec.signal 必有(宿主 DSL 保证,缺了即接线缺陷):用户点停 → tool abort 打断
 * 等待 → abort 后台 controllers(双停前半) + 打断标记落盘(interruptMarkOf,
 * 转交 runHostDebate 收尾),再把 abort 抛回宿主。不做 signal 兜底——兜底的
 * signal 永不 abort,会把双停链悬空成"前台停了、后台继续跑"的分叉默认态。
 */
export async function executeHoldTool(
  args: unknown,
  exec: { agent?: unknown; signal: AbortSignal },
): Promise<string> {
  const a = (args ?? {}) as { sessionId?: unknown; waitRound?: unknown }
  // 模型照抄拉起语里的 id 时可能带上引号/空白,先剥一层再查表(拉起语本身已裸写,双保险)。
  const rawId = typeof a.sessionId === 'string' ? a.sessionId.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim() : ''
  if (rawId === '') throw new Error('requires sessionId')
  if (!exec.signal) throw new Error('hold tool requires exec.signal (host wiring broken)')
  const session = sessions.get(rawId)
  if (!session) throw new Error(`unknown debate session: ${rawId}`)
  if (shouldHoldResolve(session.status)) return holdReturnTextOf(session)
  const rawWait = typeof a.waitRound === 'number' && Number.isFinite(a.waitRound) ? Math.floor(a.waitRound) : -1
  const signal = exec.signal
  try {
    const waited = await waitForDebateSettlement(session.id, signal, rawWait)
    if (waited.settled) return holdReturnTextOf(session)
    const { round, opening } = waited
    return holdRoundTextOf(session, round, opening)
  } catch (e) {
    // 前台 turn 被取消 → 后台跟停(双停),打断点落盘;状态机收尾交给 runHostDebate。
    try { controllers.get(session.id)?.abort() } catch { /* 忽略 */ }
    if (session.status === 'running') {
      try { session.interruptedAt = interruptMarkOf(session.transcript, session.round) } catch { /* 标记失败不掩盖 abort */ }
      try { session.flush?.() } catch { /* 落盘失败只留痕,不掩盖 abort */ }
    }
    throw e
  }
}

// ───────────────────────── 跨仓任务(task)辅助(ADR-0025) ─────────────────────────
// 从 dsh-task-launcher 移植：stamp/created/parentRootOf + taskLaunchControllers。
// task 路由挂 /dsh-session-enhance/api/task/*,与 deliberation 路由同文件逐条注册。

/** 每次 launch 一仓一控制器(stop 按 key abort 未完成的拉起；已冒出的不回收)。 */
const taskLaunchControllers = new Map<string, AbortController>()

/**
 * 推荐尝试环形缓冲(ADR-0030,排障用):最近 N 次 recommend 的描述/候选/模型原文/结论。
 * 面板文案再全也不如现场原文——调试时 GET /api/task/recommend/log 直接取，
 * 不需要用户在界面上复述、也不需要临时探针脚本(scripts/probe-recommend.mjs 同源)。
 */
export interface RecommendLogEntry {
  at: string
  description: string
  candidates: string[]
  descriptors: Record<string, string>
  ok: boolean
  error?: string
  stopReason?: string
  rawLen: number
  raw: string
  recommended: string[]
  elapsedMs: number
}

const RECOMMEND_LOG_MAX = 20
const recommendLog: RecommendLogEntry[] = []

function pushRecommendLog(entry: RecommendLogEntry): RecommendLogEntry {
  const clipped = { ...entry, raw: String(entry.raw ?? '').slice(0, 4000) }
  recommendLog.push(clipped)
  while (recommendLog.length > RECOMMEND_LOG_MAX) recommendLog.shift()
  return clipped
}

/** 读最近推荐记录(最新在后;limit 截尾)。 */
export function readRecommendLog(limit = RECOMMEND_LOG_MAX): RecommendLogEntry[] {
  const n = Math.max(1, Math.min(RECOMMEND_LOG_MAX, Number(limit) || RECOMMEND_LOG_MAX))
  return recommendLog.slice(-n)
}

function taskStampOf(nowMs: number = Date.now()): string {
  const d = new Date(nowMs)
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function taskCreatedOf(nowMs: number = Date.now()): string {
  const d = new Date(nowMs)
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 自建满血 parent(照抄 webhook 样板):meta.agentPreset + setup 里 mount 默认 preset。
 * 不挂 preset 的 parent 落在空 global 层,子 agent 继承下来只有宿主默认的少量工具。
 * cwd 继承发起会话的工作区(子 agent 再继承它,读得到用户的文件);
 * 发起会话无 cwd 才回落进程目录。主链路与 debug-child-tools 探针共用,行为一致。
 */
export async function createFullParent(
  ctx: Context,
  agents: AgentsLike,
  sessionId: string,
  route: { provider: string; model: string },
  signal: AbortSignal,
  inheritCwd?: string,
): Promise<{ agent: ParentAgent; dispose(): Promise<void>; presetId: string | null }> {
  const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
  const presets = get('agentPresets') as AgentPresetsLike | undefined
  const presetId = presets?.defaultId ?? null
  const handle = await agents.create({
    sessionId,
    meta: {
      cwd: inheritCwd !== undefined && inheritCwd !== '' ? inheritCwd : process.cwd(),
      ...(presetId !== null && presetId !== '' ? { agentPreset: presetId } : {}),
    },
    agentOptions: { provider: route.provider, model: route.model },
    signal,
    ...(presets && presetId !== null && presetId !== ''
      ? {
          setup: async (agentCtx: unknown) => {
            await presets.mount(agentCtx, presetId)
          },
        }
      : {}),
  })
  return { agent: handle.agent as ParentAgent, dispose: handle.dispose, presetId }
}

/** 读 parent 会话事件(host 直驱用)。 */
export function readParentEvents(parent: ParentAgent): { type: string; data?: unknown }[] {
  try {
    // 真实会话面是 snapshotEvents(fromSeq?,toSeqExclusive?),旧 events 接口已无。
    const snap = parent.session.snapshotEvents?.(0)
    if (Array.isArray(snap)) return snap as { type: string; data?: unknown }[]
    const legacy = parent.session.events?.(0)
    if (Array.isArray(legacy)) return legacy as { type: string; data?: unknown }[]
  } catch {
    // 会话不可读时退化为空
  }
  return []
}

/**
 * 清理宿主持久化层遗留的"只有进程内占位 claim、没有真实写句柄"的写占用。
 * 只在 tracker.writers.get(sid) === null(claimWrite 后未 adopt 任何 handle)时动手,
 * 绝不触碰真正持有写句柄的活跃会话;这能解开 web 端 resume 卡住导致的
 * `SessionAlreadyOwnedError`,让会话区镜像恢复写入。
 */
export function clearStaleWriteClaim(ctx: unknown, sid: string): boolean {
  if (sid === '') return false
  try {
    const get = (ctx as { get?: (name: string) => unknown } | undefined)?.get
    const sp = typeof get === 'function'
      ? get.call(ctx, 'sessionPersistence') as {
        tracker?: { writers?: Map<string, unknown>; releaseClaim?: (id: string) => void }
      } | undefined
      : undefined
    const tracker = sp?.tracker
    if (tracker?.writers?.get(sid) !== null || typeof tracker?.releaseClaim !== 'function') return false
    tracker.releaseClaim(sid)
    return true
  } catch {
    return false
  }
}

/**
 * 拿到可写会话区镜像的 parent:先复用活体;否则 resume 落盘会话。
 * web 端可能同时对同一 sid 做 api-session/attach → resume,单写者只允许一个赢家,
 * 撞 SessionAlreadyOwnedError 时短轮询等待赢家发布 agent/session,再直接复用它。
 */
export async function acquireMirrorParent(
  ctx: unknown,
  agents: AgentsLike | undefined,
  sid: string,
): Promise<{ agent: ParentAgent; dispose(): Promise<void>; reason: string | null }> {
  if (sid === '') return { agent: undefined as unknown as ParentAgent, dispose: async () => {}, reason: 'sid 为空' }
  const get = (ctx as { get?: (name: string) => unknown } | undefined)?.get
  const ss = typeof get === 'function' ? get.call(ctx, 'sessions') as { get?: (id: string) => unknown } | undefined : undefined
  const liveFromStore = (): { agent: ParentAgent; dispose(): Promise<void> } | null => {
    const agent = agents?.get(sid) as ParentAgent | undefined
    if (agent?.session) return { agent, dispose: async () => {} }
    const session = ss?.get?.(sid) as ParentAgent['session'] | undefined
    if (session && typeof session.append === 'function') {
      return { agent: { session } as ParentAgent, dispose: async () => {} }
    }
    return null
  }
  const first = liveFromStore()
  if (first !== null) return { ...first, reason: null }
  if (!agents?.resume) return { agent: undefined as unknown as ParentAgent, dispose: async () => {}, reason: 'agents.resume 不可用' }
  clearStaleWriteClaim(ctx, sid)
  // web 端常在页面打开/切会话时对同一 sid 做一次 attach→resume;单写者只能有一个赢家,
  // 且赢家也可能 setup 失败后释放句柄。循环等待并重试,直到拿到活体或明确超时。
  let failure: unknown = null
  for (let attempt = 0; attempt < 16; attempt++) {
    const live = liveFromStore()
    if (live !== null) return { ...live, reason: null }
    clearStaleWriteClaim(ctx, sid)
    try {
      const owned = await agents.resume({ resumeSessionId: sid })
      return { agent: owned.agent as ParentAgent, dispose: owned.dispose, reason: null }
    } catch (e) {
      failure = e
      const msg = String(e)
      // 非单写者冲突(如会话不存在)等重试也没用,直接返回原因。
      if (!msg.includes('already owned') && !msg.includes('writer-held')) {
        return { agent: undefined as unknown as ParentAgent, dispose: async () => {}, reason: msg }
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  }
  return { agent: undefined as unknown as ParentAgent, dispose: async () => {}, reason: String(failure ?? '无活体且 resume 未返回') }
}

/** 标记失败并抛错(host 直驱用)。 */
export function failSession(session: DebateSession, err: unknown, stage: 'framing' | 'dispute' | 'evidence' | 'convergence_check' | 'synth' | 'unknown' = 'unknown'): never {
  session.status = 'failed'
  const rec = classifyDebateError(err, stage)
  session.error = rec.message
  session.errorRecord = rec
  session.updatedAt = Date.now()
  throw err
}

/**
 * host 直驱后台任务:start 路由建单后调用,不阻塞 HTTP 响应。
 * parent 优先取自 ctx.agents.get(sid)(面板从 input.right 的 sessionId 传来);
 * sid 对不上则兜底取第一个活体会话(面板没传 sid 时对话区仍能直播);
 * 都没有则 host 自建一次性 parent,不再等会话 id。
 * 全程 stepOpen→stepRound×N→stepSynthesize,进度落 transcript + progress,
 * 每方写完即 mirror 进对话区 + 面板轮询展示(秒级直播,不用等整步)。
 */
export async function runHostDebate(
  ctx: Context,
  session: DebateSession,
  hint: string,
  sid: string,
  signal: AbortSignal,
  givenParent?: ParentAgent,
): Promise<void> {
  const done = (): void => {
    controllers.delete(session.id)
    session.updatedAt = Date.now()
  }
  let owned: { dispose(): Promise<void> } | null = null
  let synthParentDispose: (() => Promise<void>) | null = null
  // sid 没对上活体时,可临时 resume 用户的落盘会话,仅作对话区镜像目标(子代理仍挂自建 parent)。
  let resumedMirror: { agent: ParentAgent; dispose(): Promise<void> } | null = null
  let pair: ResidentPair | null = null
  let single: SingleThread | null = null
  // 必须在 try 外声明:catch/finally 收尾(中止/失败镜像 + 占位 turn 收尾)也要用它,
  // 否则 try 内任何异常都会被 catch 里的 `parent is not defined` 掩盖成二次崩溃。
  let parent: ParentAgent | undefined = givenParent
  let mirrorParent: ParentAgent | undefined
  try {
    const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
    const subagents = get('subagents') as SubagentsLike | undefined
    if (!subagents) throw new Error('subagents service unavailable')
    const agents = get('agents') as AgentsLike | undefined
    // 真实会话历史:硬触发时 parent 是自建的(空事件),历史按真实 sid 从活体/持久化层读。
    // DSH 0.4 里 ctx.sessions 本身就是 SessionStore,直接 get(sid) → Session.snapshotEvents(0)。
    const readRealSessionEvents = async (realSid: string): Promise<{ type: string; data?: unknown }[]> => {
      return readSessionEventsById(ctx, realSid)
    }
    // E(聊天开局):工具入口直接给 parent(天生就是发起会话,cwd 全自动),跳过 sid/自建全套。
    if ((!parent || !parent.session) && sid !== '') {
      parent = (agents?.get(sid) ?? undefined) as ParentAgent | undefined
    }
    if ((!parent || !parent.session) && agents && givenParent) {
      // 工具入口自带 parent,但 parent.session 缺失的极端兜底:取第一个活体。
      // 注意:面板硬触发(无 givenParent)绝不走这条——sid 对不上就报错,不许把
      // 占位指令投到无辜会话(2026-10-30 实测:兜底 first-live 把辩题投进工作会话)。
      try {
        const live = agents.list() ?? []
        const first = live.find((a) => (a as ParentAgent)?.session?.id) as ParentAgent | undefined
        if (first?.session) parent = first
      } catch { /* 兜底失败则走自建 */ }
    }
    // 面板硬触发 sid 对不上:降级为 host 自建 parent 继续跑(面板可看、无会话区镜像/占位)。
    // 绝不兜底 first-live——把占位/镜像投进别的会话是污染,不可接受。
    const sidMismatch = (!parent || !parent.session) && !givenParent
    if ((!parent || !parent.session) && agents) {
      // host 自建满血 parent(preset 继承链:子 agent 拿到 standard 全套工具)。
      // sid 对不上时也走这里继续跑:辩论本身不阻塞,但无法绑定发起会话(无会话区镜像/占位)。
      try {
        const full = await createFullParent(ctx, agents, `se-parent-${session.id}`, session.config.synthesizer, signal, session.config.targetCwd)
        owned = { dispose: full.dispose }
        parent = full.agent
      } catch (e) {
        throw new Error(`no-live-agent:自建 parent 失败(${e instanceof Error ? e.message : String(e)})${sidMismatch ? `；原因为未绑定发起会话(sid=${sid === '' ? '空' : '对不上'})` : ''}`)
      }
    }
    if ((!parent || !parent.session) && sidMismatch) {
      throw new Error(`no-live-agent:未绑定发起会话(sid=${sid === '' ? '空' : '对不上'}),且 agents 服务不可用,无法降级运行——请刷新/重新打开当前会话后再试`)
    }
    if (!parent || !parent.session) throw new Error('no-live-agent:面板没拿到当前会话 id,先在 3080 打开一个会话再重试')
    // 闭包内 TS 不对外部 let 收窄,固定一个非空常量给 live 回调与同步回调用;
    // catch/finally 仍读外层 parent(可能 undefined,已做可空处理)。
    const liveParent: ParentAgent = parent
    mirrorParent = liveParent
    // 真实会话(parent 来自 agents.get(sid))才镜像进度到对话区;自建 parent 没有对话区可写。
    // mirrorToChat 必须同时认 sid:parent.session.id 与传入 sid 一致,才是真的发起会话。
    // 否则(兜底/错配)mirror 会把辩题刷进无辜会话——与占位投错同源,同拦。
    if (owned === null && sid !== '' && parent.session.id !== sid) {
      throw new Error(`wrong-parent:发起会话对不上(sid=${sid},实际拿到 ${String(parent.session.id)}),占位与镜像无处可投——请在目标会话输入框有内容时再点开始(不兜底,防串会话污染)`)
    }
    session.mirrorToChat = owned === null
    session.parentSid = owned === null ? (parent.session.id as string) : null
    if (sidMismatch) {
      session.parentSid = null
      session.mirrorToChat = false
      session.placeholderRaised = false
      // 复用活体或 resume 落盘会话来写镜像(开题/每轮/结论);不唤醒模型、不占位 turn。
      const acquired = await acquireMirrorParent(ctx, agents, sid)
      if (acquired.reason === null) {
        resumedMirror = { agent: acquired.agent, dispose: acquired.dispose }
        mirrorParent = acquired.agent
        session.mirrorToChat = true
        session.parentSid = sid
        session.mirrorError = null
      } else {
        session.mirrorError = `未写入会话区(sid=${sid === '' ? '空' : sid.slice(0, 20)}…):${acquired.reason.slice(0, 160)}`
      }
    }
    if (signal.aborted) throw new Error('aborted')
    // 历史:真实 parent 读自有事件;自建 parent(硬触发)按真实 sid 读活体或持久化层,
    // 辩手开题能引用前面聊的上下文,不再是孤立的一句话。
    const parentEvents = readParentEvents(parent)
    const historyEvents = owned !== null ? await readRealSessionEvents(sid) : []
    const autoEvents = historyEvents.length > 0 ? historyEvents : parentEvents
    const baseAuto = resolveStartQuestion(autoEvents, hint)
    // 防递归:机器生成的 hold 控制语确定性拦死,绝不进入 AI 提炼流程。
    if (isHoldControlText(baseAuto.question) || isHoldControlText(hint)) {
      throw new Error('hold-prompt-as-question:输入内容看起来是上一轮的占位/hold 指令,不是新辩题——请直接写下要辩论的问题,或在 3080/3090 重新打开会话再试')
    }
    if (baseAuto.question === '') throw new Error(`empty-question:输入框没有问题(sid=${sid === '' ? '空' : '对不上'},无历史可读),先写下要辩论的问题再点开始`)
    // 论题以用户输入为准:AI 提炼只在用户点「提示词优化」时经 /api/refine-question 显式触发,
    // 启动时绝不静默改写,避免多轮辩论跑在模型自作主张的题上。
    session.config.auto = baseAuto
    const auto = session.config.auto
    // 秒级直播:建单→自动判断完成即有进度,不用等第一个模型输出。
    setProgress(session, `已启动:「${auto.question}」(建构 ${session.config.builder.model} vs 挑战 ${session.config.challenger.model},共 ${session.config.maxRounds} 轮)。建构者开写中…`)
    if (sidMismatch) {
      setProgress(session, resumedMirror !== null
        ? `已启动(会话区镜像已恢复):问题「${auto.question}」`
        : `已启动(仅面板记录):未绑定发起会话或会话正被占用。问题:「${auto.question}」`)
    }
  mirror(mirrorParent, session, `⚔ 辩论开始:「${auto.question}」\n- 建构 ${session.config.builder.model} vs 挑战 ${session.config.challenger.model}\n- 共 ${session.config.maxRounds} 轮，结束后会自动发总结\n- 过程每轮会同步小结（面板有完整 transcript）`)
    // 前台占位拉起(ADR-0027):对 parent followup 一条 hold 指令,idle 起 turn,running 只排队。
    // 模型照做调 hold 即进运行态;自建 parent 没有对话区可看,跳过;拉不起只降级,不拦辩论。
    // 跳过/失败都记 progress:面板能回答"为什么这局没起 turn",不用猜。
    // placeholderRaised 给收尾用:没拉起的局 closePlaceholderTurn 直接跳过 cancel。
    try {
      if (owned === null && typeof parent.followup === 'function') {
        parent.followup({
          id: `se-hold-${session.id}`,
          role: 'user',
          content: [{ type: 'text', text: holdPromptOf(session.id, auto.question) }],
          source: { kind: 'user' },
        })
        session.placeholderRaised = true
      } else {
        session.placeholderRaised = false
        setProgress(session, `${session.progress}（前台占位未拉起:${owned !== null ? '自建 parent 无对话区' : 'parent 无 followup'}，进度走面板+对话区直播）`)
      }
    } catch (e) {
      session.placeholderRaised = false
      setProgress(session, `${session.progress}（前台占位拉起失败:${e instanceof Error ? e.message : String(e)}，进度走面板+对话区直播）`)
    }
    // 开写镜像去重:互盲开题 path 会连调两次同一文案(setProgress 覆盖无感,
    // mirror append 则会连刷两条同样的 ⏳ 行),连续相同只镜一次。
    let lastStartMirrored = ''
    const live = {
      onStart: (who: string): void => {
        setProgress(session, who)
        // 实时显示:每方开写即在发起会话对话区留一行(append 日志,不唤醒模型)。
        // 用户在自己会话里即见"谁在写",不用切面板;进度全文仍在面板 state。
        if (who !== lastStartMirrored) {
          lastStartMirrored = who
          mirror(liveParent, session, `⏳ ${who}`)
        }
      },
      onSide: (who: string, title: string, text: string): void => {
        setProgress(session, `${title}已出,面板/对话区同步`)
        // v4:只镜像「结论摘要」前几行 + answer,不再把全文灌进对话区
        // (旧行为 10 轮灌 10.9 万字,对话区不可读);全文仍在 transcript,面板可看。
        mirror(liveParent, session, `**${title}**\n${chatDigest(text)}`)
        // H3 结构门:缺段如实报(只审计不 gate——脏输出仍落 transcript,rounds 记 malformedSides)。
        const missing = missingSections(text)
        if (missing.length > 0) {
          mirror(liveParent, session, `⚠️ ${title}缺段:缺「${missing.join('」「')}」(原文照收,停机判定已记 malformedSides,面板 rounds 可查)`)
        }
      },
    }
    // S1:常驻优先——建对成功则开题+交锋全走交棒(handoff),记忆留在常驻会话里;
    // 建对失败(agents 不可用/setup 被拒)才回退一次性起辩,transcript 为空时才可退。
    if (agents) {
      try {
        setProgress(session, `单线分叉创建中(交替线,种子=当前上下文)…`)
        single = await createSingleThread(ctx, agents, parent, session.id, signal, session.config.targetCwd)
        session.mode = 'single'
        session.residentError = null
        // S16:生效笼型并入已启动行。核对源 = parent 的 schemas 全局视图(与 debug-agent 同源);
        // 取不到按种子先发、标未核对(挑战者终轮结论:不把可选接口当启动硬依赖)。
        try {
          const tools = (parent as unknown as { ctx?: { get(name: string): unknown } }).ctx?.get('tools') as
            | { schemas?: (scope?: unknown) => Array<{ name?: unknown }> }
            | undefined
          const all = tools?.schemas?.(parent) as Array<{ name?: unknown }> | undefined
          const resolved = resolveToolAllow(DEBATER_TOOL_ALLOW, all === undefined ? undefined : visibleNamesOf(all))
          session.cageNote = cageLabel(resolved.allow, resolved.dropped, resolved.unverified)
        } catch {
          session.cageNote = cageLabel(DEBATER_TOOL_ALLOW, [], true)
        }
        // 笼标签进已启动行:会话可见生效笼型,不只写日志(辩论结论,开局挂一次,不必每轮刷新)。
        setProgress(session, `已启动:「${auto.question}」(单线交替,共 ${session.config.maxRounds} 轮)。${session.cageNote}。建构者开写中…`)
      } catch (e) {
        if (signal.aborted) throw new Error('aborted')
        // 单线失败原因先留着(面板/探针要能回答"为什么这局不是单线");常驻再失败才覆盖。
        const singleError = (e as Error)?.message ?? String(e)
        try {
          setProgress(session, `常驻辩手建对中(建构 ${session.config.builder.model} vs 挑战 ${session.config.challenger.model})…`)
          pair = await createResidentPair(ctx, agents, parent, session.id, session.config.builder, session.config.challenger, signal, session.config.targetCwd)
          session.mode = 'resident'
          // 笼标签进已启动行:会话可见生效笼型,不只写日志(辩论结论,开局挂一次,不必每轮刷新)。
          setProgress(session, `已启动:「${auto.question}」(建构 ${session.config.builder.model} vs 挑战 ${session.config.challenger.model},共 ${session.config.maxRounds} 轮)。${session.cageNote}。建构者开写中…`)
        } catch (e2) {
          if (signal.aborted) throw new Error('aborted')
          // 回退必须可观测:单线、常驻两段失败原因都留(分号隔开),面板/探针能回答整条回退链。
          session.residentError = `single:${singleError}; resident:${(e2 as Error)?.message ?? String(e2)}`
          session.mode = 'oneShot'
          setProgress(session, `单线/常驻均失败(${session.residentError}),回退一次性起辩…`)
          mirror(mirrorParent, session, `⚠ 单线分叉与常驻建对均失败,已回退一次性起辩。原因:${session.residentError}`)
          pair = null
        }
      }
    } else {
      session.mode = 'oneShot'
      session.residentError = 'agents service unavailable'
    }
    try {
      if (single) {
        await stepOpenSingle(single, session, signal, {
          onStart: () => live.onStart('建构者开写中(单线)…'),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? '建构者开题(单线)' : '挑战者开题(单线·见建构原文)',
            `问题:${auto.question}\n题型:${auto.questionType}\n\n${text}`),
        })
      } else if (pair) {
        await stepOpenResident(pair, session, signal, {
          onStart: () => live.onStart('建构者与挑战者互盲开写中(常驻)…'),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? '建构者开题(先到先播·常驻)' : '挑战者开题(互盲·常驻)',
            `问题:${auto.question}\n题型:${auto.questionType}\n\n${text}`),
        })
      } else {
        await stepOpen(subagents, parent, session, signal, {
          onStart: () => live.onStart('建构者与挑战者互盲开写中…'),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? '建构者开题(先到先播)' : '挑战者开题(互盲)',
            `问题:${auto.question}\n题型:${auto.questionType}\n\n${text}`),
        })
      }
    } finally {
      // 开题即失败且走的是常驻/单线:成对回收,不留孤儿会话。
      if (pair && session.round < 0) {
        try { await pair.dispose() } catch { /* 回收失败不掩盖开题错 */ }
        pair = null
      }
      if (single && session.round < 0) {
        try { await single.dispose() } catch { /* 回收失败不掩盖开题错 */ }
        single = null
      }
    }
    setProgress(session, `开题完成,进入第 1/${session.config.maxRounds} 轮交锋`)
    const bOpen = Array.isArray(session.transcript) ? [...session.transcript].reverse().find((e) => e.role === 'builder' && e.round === 0)?.text ?? '' : ''
    const cOpen = Array.isArray(session.transcript) ? [...session.transcript].reverse().find((e) => e.role === 'challenger' && e.round === 0)?.text ?? '' : ''
    mirrorMain(mirrorParent, session, `📌 开题完成（进入交锋）\n- 建构者: ${chatDigest(bOpen, 2)}\n- 挑战者: ${chatDigest(cOpen, 2)}`)
    // 按轮唤醒(ADR-0027):开题完成即唤醒一次(水位 0),让占位模型发开题主节点。
    // 唤醒失败不拦辩论——hold 侧水位已超已见会直接过,纯属早晚问题。
    try { notifyHoldSettled(session.id) } catch { /* 唤醒失败不拦交锋 */ }
    let stop: StopReason | null = null
    for (let r = 1; r <= session.config.maxRounds; r++) {
      if (signal.aborted) throw new Error('aborted')
      // S17 接管快照:每轮边界采一次发起会话忙闲(轮询不订阅,host 侧无 parent.ctx 监听保证)。
      try { session.parentBusy = parentBusyOf(parent) } catch { /* 采样失败不拦轮次 */ }
      // 常驻已建对则整场走交棒;中途失败即停,不中途切一次性(记忆形状不同,混跑污染 transcript)。
      let bOut: string
      let cOut: string
      let relayChars = 0
      if (single) {
        const out = await stepRoundSingle(single, session, signal, {
          onStart: (role) => live.onStart(role === 'builder' ? `第 ${r} 轮建构方开写中(单线)…` : `第 ${r} 轮挑战方开写中(单线)…`),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? `交锋第 ${r}/${session.config.maxRounds} 轮·建构方(单线)` : `交锋第 ${r}/${session.config.maxRounds} 轮·挑战方(单线)`,
            text),
        })
        bOut = out.builderOut
        cOut = out.challengerOut
        relayChars = out.builderRelayChars
      } else if (pair) {
        const out = await stepRoundResident(pair, session, signal, {
          onStart: (role) => live.onStart(role === 'builder' ? `第 ${r} 轮建构方开写中(常驻)…` : `第 ${r} 轮挑战方开写中(常驻)…`),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? `交锋第 ${r}/${session.config.maxRounds} 轮·建构方(常驻)` : `交锋第 ${r}/${session.config.maxRounds} 轮·挑战方(常驻)`,
            text),
        })
        bOut = out.builderOut
        cOut = out.challengerOut
        relayChars = out.builderRelayChars
      } else {
        const out = await stepRound(subagents, parent, session, signal, {
          onStart: (role) => live.onStart(role === 'builder' ? `第 ${r} 轮建构方开写中…` : `第 ${r} 轮挑战方开写中…`),
          onSide: (role, text) => live.onSide(role,
            role === 'builder' ? `交锋第 ${r}/${session.config.maxRounds} 轮·建构方(先到先播)` : `交锋第 ${r}/${session.config.maxRounds} 轮·挑战方`,
            text),
        })
        bOut = out.builderOut
        cOut = out.challengerOut
        relayChars = out.builderRelayChars
      }
      // 停机判定:解析只做一次,判定与审计共用同一份输入(recordRoundAndJudge,ADR-0014)。
      // 出处指针审计:存在性探针相对 targetCwd 验,只记 rounds[].pointerAudit,不 gate 停机。
      const exists = await pointerExistsFn(session.config.targetCwd)
      const verdict = recordRoundAndJudge(session, r, bOut, cOut, relayChars, exists ?? undefined)
      // 按轮唤醒(ADR-0027):本轮已落 rounds,水位+1,占位模型发本轮小结主节点。
      // 放判定之后、停机分支之前——convergence/saturation 的 break 也经过这里,
      // 模型先拿本轮小结发主节点,终局落定再拿结算文案收尾。
      try { notifyHoldSettled(session.id) } catch { /* 唤醒失败不拦停机判定 */ }
      const roundNo = r
      const roundRec = session.rounds[session.rounds.length - 1]
      if (roundRec) {
        // 里程碑主节点:host 直写展开气泡,不依赖模型转发(v0.15)。
        mirrorMain(mirrorParent, session, roundMirrorText(session, roundNo))
      }
      if (verdict === 'framework_aligned') {
        const gates = evaluateStopGates(session.rounds, session.config.maxRounds)
        const unmet = gates.unmet.length > 0 ? ` 未满足: ${gates.unmet.join(', ')}` : ''
        setProgress(session, `第 ${r}/${session.config.maxRounds} 轮双方答案一致,但仅为框架一致(未过最小轮次/门控),继续验证${unmet}`)
        mirror(mirrorParent, session, `⚠️ 第 ${r} 轮双方 agree 同一答案,但仅为框架一致(待验证),不记为收敛——继续验证。${unmet}`)
      } else if (verdict === 'convergence') {
        stop = 'convergence'
        const atCap = r >= session.config.maxRounds
        setProgress(session, atCap
          ? `第 ${r} 轮双方认可同一答案,但这已经是上限轮(${session.config.maxRounds} 轮):压线收敛`
          : `第 ${r}/${session.config.maxRounds} 轮双方认可同一答案,提前停机`)
        mirror(mirrorParent, session, atCap
          ? `✅ 第 ${r} 轮双方 agree 同一答案,但上限就是 ${session.config.maxRounds} 轮——这是压线共识,不是提前收敛。轮数给得刚好还是偏紧,看收尾陈述里的提示再定。进入制图。`
          : `✅ 共识收敛:第 ${r} 轮双方 agree 同一答案,交锋提前结束,进入制图。`)
        break
      } else if (verdict === 'saturation' || verdict === 'evidence_insufficient') {
        stop = verdict
        const stalled = session.rounds[session.rounds.length - 1]?.pendingItems
        // 停滞优先于循环:清单逐条相同 × 多轮是更强的停机信号,循环判据已显式排除静止清单,
        // 这里再按顺序兜底一次(判据改了顺序也不误报)。
        const isStalled = pendingStalled(session.rounds)
        const looped = !isStalled && isTopicLoop(session.rounds)
        if (verdict === 'evidence_insufficient') {
          setProgress(session, `第 ${r}/${session.config.maxRounds} 轮证据不足,停止继续辩论`)
          mirror(mirrorParent, session, `🛑 证据不足:第 ${r} 轮未满足收敛门(证据/可核验性不足),进入制图。`)
        } else {
          setProgress(session, looped
            ? `第 ${r}/${session.config.maxRounds} 轮议题循环(清单清不空、答案面不动),提前停机`
            : `第 ${r}/${session.config.maxRounds} 轮焦点停滞/无新增,提前停机`)
          mirror(mirrorParent, session, looped
            ? `🛑 议题循环:第 ${r} 轮起连续多轮清单清不空、答案面不动(同一格子里换尺子打转),再谈只是烧轮次,提前收尾进入制图。结论面没动,不是没谈完。`
            : isStalled && stalled && stalled.length > 0
              ? `🛑 焦点停滞:第 ${r} 轮起未决清单连续两轮没变(仍是 ${stalled.length} 条),再谈也不会推进,提前收尾进入制图。`
              : `🛑 覆盖饱和:第 ${r} 轮无新增视角/缺口/状态变化,交锋提前结束,进入制图。`)
        }
        break
      } else if (verdict === 'maxRounds') {
        stop = 'maxRounds'
        // 跑满细分:一方已接受(答案归一化一致,只剩记账分歧)≠ 谈崩——结论可用,直接在进度里说清。
        // 同源判据见 debate.ts isOneSidedAccept(这里只有单轮,用 rounds 拼一轮数组复用它)。
        const last = session.rounds[session.rounds.length - 1]
        const oneSided = last !== undefined && isOneSidedAccept([last], 'maxRounds')
        if (oneSided) {
          setProgress(session, `跑满 ${session.config.maxRounds} 轮:一方已接受同一答案,只剩记账分歧——结论可用,进入制图`)
        }
      } else if (r < session.config.maxRounds) {
        setProgress(session, `第 ${r}/${session.config.maxRounds} 轮完成,进入第 ${r + 1} 轮`)
      }
    }
    session.stopReason = stop ?? 'maxRounds'
    setProgress(session, '交锋完成,制图员写地图中…')
    // H5 制图失败兜底:制图 one-shot 炸了(旧局 se-mvtbip75-1 即死在这步),
    // 交锋实录仍在——用判定数据拼 fallback 摘要,整局按 done-with-fallback 收,
    // 不再整局 failed 让用户白等。error 如实记制图失败原因,面板/报告可查。
    try {
      let synthParent = parent
      try {
        if (agents && (!synthParent || !synthParent.id || agents.get(synthParent.id as string) !== synthParent)) {
          const synthSignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
          const full = await createFullParent(ctx, agents, `se-parent-${session.id}-synth`, session.config.synthesizer, synthSignal, session.config.targetCwd)
          synthParent = full.agent
          synthParentDispose = full.dispose
        }
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        mirror(mirrorParent, session, `⚠️ 制图 parent 注册失败(${why}),沿用原 parent 试跑;若仍失败将走结构化兜底。`)
      }
      await stepSynthesize(subagents, synthParent ?? parent, session, signal, {
        onStart: () => live.onStart('制图员写地图中…'),
        onSide: (_role, text) => {
          setProgress(session, '成果地图已出')
          // v4 收尾陈述:制图员的「决策摘要」优先;漏写则用判定数据兜底。
          // 兜底要传上限:只有 host 知道上限,猜上限等于实际轮数会把"提前收敛"误标成撞线。
          // 缺口年龄同理:从 transcript 原文现算,不猜不编;制图员写了摘要则不打扰原文。
          const decision = extractDecisionSummary(text)
          session.decisionSummary = decision !== '' ? `## ${DECISION_SECTION}\n${decision}` : buildFallbackSummary(auto.question, session.rounds, session.stopReason, session.config.maxRounds, gapSpansOf(session))
          mirrorMain(liveParent, session, finalStatement(auto.question, session.decisionSummary, stopReasonText(session)))
        },
      })
    } catch (e) {
      const synthError = e instanceof Error ? e.message : String(e)
      if (signal.aborted || synthError === 'aborted') throw e
      session.mapText = null
      const rec = classifyDebateError(e, 'synth')
      session.error = `synthesizer-failed:${rec.message}`
      session.errorRecord = rec
      session.decisionSummary = buildFallbackSummary(auto.question, session.rounds, session.stopReason, session.config.maxRounds, gapSpansOf(session))
      mirror(mirrorParent, session, `⚠️ 制图员失败(${rec.code}:${rec.message}),交锋实录仍在——已用判定数据兜底收尾,全文见面板 transcript。${debugTailOf(session)}`)
      mirrorMain(mirrorParent, session, finalStatement(auto.question, session.decisionSummary, stopReasonText(session)))
    }
    setProgress(session, '已完成')
    session.status = 'done'
    // 详细摘要与停机原因已随 finalStatement 作为唯一终局主节点直写;
    // 这里留一条折叠 trace 记录,不重复刷第二条大段气泡。
    mirror(mirrorParent, session, `✅ 辩论总结（${stopReasonText(session)}）\n${(session.decisionSummary ?? '').split('\n').slice(0, 16).join('\n')}${debugTailOf(session)}`)
    // 结论文档(ADR-0019):先落盘再报路径。
    // 顺序不能反——路径先说出口而文件其实没写成,比不报路径更糟。
    const rel = await writeReport(session)
    if (rel !== null) {
      mirror(mirrorParent, session, `📄 结论文档已存:\`${rel}\`\n(工作区 ${session.config.targetCwd ?? '?'};对话区这条消息会被上下文压缩,文件不会——以后直接读这个文件就能拿回全文)${debugTailOf(session)}`)
    } else if (session.reportError !== null && session.reportError !== 'no-target-cwd') {
      mirror(mirrorParent, session, `⚠️ 结论文档没能落盘(${session.reportError});完整记录仍在辩论面板里。${debugTailOf(session)}`)
    }
    await persist(ctx, session)
    // 前台占位收尾(ADR-0027):唤醒 hold 等待者后一个宏任务收 turn。
    // v0.15 起主节点全部 host 直写,不再等模型发正文;用户点停走 /api/interrupt 直接 cancel。
    notifyHoldSettled(session.id)
    schedulePlaceholderClose(parent, session)
    done()
  } catch (err) {
    const p = parent as unknown as ParentAgent | undefined
    if (signal.aborted || (err instanceof Error && err.message === 'aborted')) {
      session.status = 'stopped'
      session.error = null
      session.errorRecord = null
      if (p?.session) {
        mirrorMain(mirrorParent ?? p, session, `🛑 辩论已中止${session.config?.auto?.question ? `「${session.config.auto.question}」` : ''}。`)
        mirror(mirrorParent ?? p, session, `🛑 中止明细${debugTailOf(session)}`)
      }
    } else {
      session.status = 'failed'
      const rec = classifyDebateError(err, computeDebateStage(session.rounds, session.status))
      session.error = rec.message
      session.errorRecord = rec
      if (p?.session) {
        mirrorMain(mirrorParent ?? p, session, `❌ 辩论失败：${rec.message}\n建议：${rec.action}`)
        mirror(mirrorParent ?? p, session, `❌ 失败明细（${rec.code}@${rec.stage}）${debugTailOf(session)}`)
      }
    }
    // 失败/中止也要落盘:面板重启后还能看到"这局挂在哪",否则只剩一个丢失的 id。
    await persist(ctx, session)
    // 前台占位收尾(ADR-0027):中止也是 settlement,同样唤醒后收 turn。
    notifyHoldSettled(session.id)
    schedulePlaceholderClose(parent, session)
    done()
  } finally {
    if (single) {
      try { await single.dispose() } catch { /* 单线回收失败不影响结果 */ }
      // 临时会话+文档存档:文档已落盘(persist 在 try/catch 里做了),分叉盘文件清掉不留。
      // 清扫失败只留痕(记 session.sweepError,面板可见),不掩盖辩论结果。
      try {
        const sweep = await sweepSingleThread(ctx, session.id)
        if (sweep.errors.length > 0) {
          session.sweepError = sweep.errors.join('; ')
        }
        session.sweptSessions = sweep.removed
      } catch (e) {
        session.sweepError = e instanceof Error ? e.message : String(e)
      }
    }
    if (pair) {
      try { await pair.dispose() } catch { /* 常驻回收失败不影响结果 */ }
    }
    if (resumedMirror) {
      try { await resumedMirror.dispose() } catch { /* 恢复会话回收失败不影响结果 */ }
    }
    if (owned) {
      try { await owned.dispose() } catch { /* 自建 parent 回收失败不影响结果 */ }
    }
    if (synthParentDispose) {
      try { await synthParentDispose() } catch { /* 制图 parent 回收失败不影响结果 */ }
    }
  }
}
/** 子 agent 面:最小面已迁 host/types,重导出见顶。(askSubagent 已迁 host/cage。) */

/** 文本块提取:子 agent 输出的 assistant 文本。(已迁 host/cage,重导出见顶。) */

/** 辩论子 agent 工具笼(S16 白名单:只读论证员)。(已迁 host/cage,重导出见顶。) */

/** 启动核对(S16)。(已迁 host/cage,重导出见顶。) */

/** 从 schemas 原始形状里抽全局工具名。(已迁 host/cage,重导出见顶。) */

/** 笼标签(S16)。(已迁 host/cage,重导出见顶。) */

/** 执行期 guard(S16)。(已迁 host/cage,重导出见顶。) */

/**
 * 打断点(S17 双停与可观测,原名会话接管):transcript 最后一条的位置,面板照此画线,不猜不编。
 * 空实录记 null(开题前就停了,没东西可指)。纯函数,可单测。
 */
export function interruptMarkOf(
  transcript: Array<{ round: number; seq: number }>,
  _round: number,
): { round: number; seq: number } | null {
  const last = transcript[transcript.length - 1]
  if (!last) return null
  return { round: last.round, seq: last.seq }
}

/**
 * 发起会话忙快照(S17 双停与可观测,原名会话接管):只认 parent.status==='running',别的全算闲。
 * parent 是外部引用不落盘,落盘的是这个快照(state 暴露,面板显示"发起会话忙/闲")。
 * 形状未知(null/缺 status/别的值)一律按闲处理,不误报忙。纯函数,可单测。
 */
export function parentBusyOf(parent: unknown): boolean {
  if (parent === null || typeof parent !== 'object') return false
  return (parent as { status?: unknown }).status === 'running'
}

/**
 * 一键双停的执行计划(S17 双停与可观测,原名会话接管):先停 parent turn,后 abort 后台 debate。
 * keepInbox:true 是关键——用户打断时说的那句话要留着,不清空。
 * 纯函数,可单测;IO(调 cancel/abort)在路由里。
 */
export function interruptPlanOf(_parentSid: string | null): { cancelKind: 'user'; keepInbox: true } {
  return { cancelKind: 'user', keepInbox: true }
}

/**
 * 双停前台侧的原因码(ADR-0027):parentSid 为空时前台无事可停,给可读原因而不是报错。
 * 自建 parent 的局本来就没占位 turn(placeholderRaised=false) → 'no-placeholder-turn';
 * 老记录/未知原因缺 parentSid → 'no-parent-sid'。纯函数,可单测。
 */
export function interruptParentErrorOf(parentSid: string | null, placeholderRaised?: boolean): string {
  return parentSid ? '' : (placeholderRaised === false ? 'no-placeholder-turn' : 'no-parent-sid')
}

/** 常驻辩手轮次卡死阈值。(与 turnVerdict/PROGRESS 一并迁 host/cage,常量重导出见顶。) */

/** 子 agent 固定 delegation 声明。(已迁 host/resident,SUBAGENT_DELEGATION_CONTEXT 重导出见顶。) */

/** 读常驻辩手自有事件。(已迁 host/resident,重导出见顶。) */

/** 工具心跳(heartbeat)。(已迁 host/resident,重导出见顶。) */

/** 文本块数组取文本(交棒结论提取用)。(已迁 host/resident,私函数随模块走。) */

/** durable stream 记录取文本。(已迁 host/resident,私函数随模块走。) */

/** 交棒结论(handoff_conclusion)提取。(已迁 host/resident,重导出见顶。) */

/** 本 epoch 最后一个 turn/end 的终端原因。(已迁 host/resident,重导出见顶。) */

/** 本 epoch 最后一个 turn/end 的终端细节。(已迁 host/resident,重导出见顶。) */

/** 常驻辩手建对。(已迁 host/resident,重导出见顶。) */

/** isRetriableTurnError/driveResidentTurn。(已迁 host/resident,重导出见顶。) */

/**
 * 常驻辩手建对:整场存活的两个可续聊子会话(各绑自己的模型路由)。
 * composition 照抄子 agent 链路:先 join parent 的 preset 生成(优先 composeFrom,保证与 parent 同代),
 * 再挂 delegation 声明,最后 tools.restrict(deny 笼)。persona 不另挂:角色定义随每轮 prompt 进 inbox,
 * 常驻记忆里自然有。
 * parentAgent 活体拥有:parent 销毁时连带回收;meta 另带子会话血统
 * (parentSession/isSeeded/origin/delegationDepth,照抄 dsh-subagent childSessionMeta):
 * origin=subagent 让侧边栏隐藏(parent 目录见 subagentCatalog,不堆未分组),
 * isSeeded=false 保证互盲(不继承 parent 历史)。
 */
/** 常驻辩手建对 + 交棒驱动。(已迁 host/resident,重导出见顶。) */

/** 取自动判断(未 resolve 抛错)。 */
function requireAuto(session: DebateSession): NonNullable<DebateConfig['auto']> {
  const auto = session.config.auto
  if (!auto) throw new Error('deliberation session not resolved: auto context missing')
  if (auto.question === '') throw new Error('empty-question: no user message found in parent session')
  return auto
}

function pushEntry(session: DebateSession, role: TranscriptEntry['role'], round: number, text: string): void {
  session.transcript.push({ seq: session.transcript.length + 1, role, round, text })
  session.updatedAt = Date.now()
  session.flush?.()
}

function lensObjsOf(session: DebateSession): LensTemplate[] {
  return requireAuto(session).lenses
    .map((id) => findLens(id))
    .filter((l): l is LensTemplate => l !== undefined)
}

/** 直播钩子:每方开写/写完即回调(host 直驱用来秒级播进度+镜像对话区)。 */
export interface StepLive {
  onStart?: (role: 'builder' | 'challenger' | 'synthesizer') => void
  onSide?: (role: 'builder' | 'challenger' | 'synthesizer', text: string) => void
}

/**
 * 第一步:开题(互盲并行)。返回双方开题文本(调用方负责进会话)。
 * 防呆:配置不同模型但双方自报一致 → 抛 model-route-ineffective。
 * 独立结算:一边挂了另一边的内容不丢,错误里带上已出的那方(好定位是模型慢还是工具 hang)。
 */
export async function stepOpen(
  subagents: SubagentsLike,
  parent: ParentAgent,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ builderOpen: string; challengerOpen: string }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  const lensObjs = lensObjsOf(session)
  const ctxText = auto.context ?? ''
  live?.onStart?.('builder')
  live?.onStart?.('challenger')
  const runOne = async (role: 'builder' | 'challenger', route: { provider: string; model: string }): Promise<string> => {
    const text = await askSubagent(subagents, parent, session.id, role, buildBuilderPrompt(auto.question, lensObjs, auto.questionType, ctxText, methodology), route, signal)
    pushEntry(session, role, 0, text)
    live?.onSide?.(role, text)
    return text
  }
  const settled = await Promise.allSettled([
    runOne('builder', cfg.builder),
    runOne('challenger', cfg.challenger),
  ])
  const [b, c] = settled
  if (b.status === 'rejected' || c.status === 'rejected') {
    const bErr = b.status === 'rejected' ? String((b.reason as Error)?.message ?? b.reason) : null
    const cErr = c.status === 'rejected' ? String((c.reason as Error)?.message ?? c.reason) : null
    throw new Error(`open-failed: builder=${bErr ?? 'ok'}, challenger=${cErr ?? 'ok'}`)
  }
  const builderOpen = b.value
  const challengerOpen = c.value
  session.round = 0
  const echoA = extractModelEcho(builderOpen)
  const echoB = extractModelEcho(challengerOpen)
  if (isRouteIneffective(echoA, echoB, cfg.builder, cfg.challenger)) {
    throw new Error(`model-route-ineffective: both sides report ${echoA}`)
  }
  return { builderOpen, challengerOpen }
}

/**
 * 第一步(常驻):开题(互盲并行)。prompt 构造与 one-shot 完全同形,只是驱动换成交棒。
 * 常驻记忆里自然有角色定义,开题 prompt 即首个 turn 的 inbox 载荷。
 */
export async function stepOpenResident(
  pair: ResidentPair,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ builderOpen: string; challengerOpen: string }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  const lensObjs = lensObjsOf(session)
  const ctxText = auto.context ?? ''
  live?.onStart?.('builder')
  live?.onStart?.('challenger')
  const runOne = async (role: 'builder' | 'challenger'): Promise<string> => {
    const agent = role === 'builder' ? pair.builder : pair.challenger
    // 与 stepOpen 同形:双方互盲,都用建构开题 prompt 铺首轮(挑战者的钢人化从第 1 轮开始)。
    // 流发布:结论以 transcript 为准,streaming 只是实时预览;双方都落盘后统一清,
    // 避免先跑完的那方出现"流已清、文未落"的空窗(开题并行,正式文本要等两边都出才落)。
    const text = await driveResidentTurn(agent, buildBuilderPrompt(auto.question, lensObjs, auto.questionType, ctxText, methodology), role, signal,
      (p) => { session.streaming[role] = { round: 0, kind: p.kind, text: p.text } })
    pushEntry(session, role, 0, text)
    live?.onSide?.(role, text)
    return text
  }
  const settled = await Promise.allSettled([
    runOne('builder'),
    runOne('challenger'),
  ])
  const [b, c] = settled
  if (b.status === 'rejected' || c.status === 'rejected') {
    const bErr = b.status === 'rejected' ? String((b.reason as Error)?.message ?? b.reason) : null
    const cErr = c.status === 'rejected' ? String((c.reason as Error)?.message ?? c.reason) : null
    throw new Error(`open-failed: builder=${bErr ?? 'ok'}, challenger=${cErr ?? 'ok'}`)
  }
  const builderOpen = b.value
  const challengerOpen = c.value
  session.round = 0
  // 开题流统一清:双方正式文本都已落 transcript,预览使命结束(避免先跑完那方的空窗)。
  delete session.streaming.builder
  delete session.streaming.challenger
  const echoA = extractModelEcho(builderOpen)
  const echoB = extractModelEcho(challengerOpen)
  if (isRouteIneffective(echoA, echoB, cfg.builder, cfg.challenger)) {
    throw new Error(`model-route-ineffective: both sides report ${echoA}`)
  }
  return { builderOpen, challengerOpen }
}

/**
 * 第二步(常驻):交锋一轮(串行 A→B)。prompt 构造与 one-shot 同形(含原有的 builder 侧用挑战 prompt 的形状),
 * 只换驱动:建构先接对方上一段,挑战再接建构本轮。记忆在常驻会话里,交棒载荷只是对方结论。
 */
export async function stepRoundResident(
  pair: ResidentPair,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ round: number; builderOut: string; challengerOut: string; builderRelayChars: number }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  const next = session.round + 1
  if (next > cfg.maxRounds) throw new Error(`rounds-exhausted: maxRounds=${cfg.maxRounds}`)
  if (signal.aborted) throw new Error('aborted')
  const ctxText = auto.context ?? ''
  const prevRound = session.round
  const builderPrevRaw = prevRound === 0
    ? lastBy(session, 'builder', 0)
    : lastBy(session, 'challenger', prevRound)
  // 交棒载荷(ADR-0015):对方文本首次进入本方视野传全文,此后跨轮传瘦身;全文留 transcript。
  const brief = prevRound === 0 ? { text: builderPrevRaw, briefChars: builderPrevRaw.length } : slimHandoff(builderPrevRaw)
  const builderPrev = brief.text
  // v4 焦点账本:上一轮挑战者的未决清单原样带进本轮,只谈这些。
  const focus = focusBlockOf(session)
  live?.onStart?.('builder')
  const bRes = await driveResidentTurnWithMeta(pair.builder, buildBuilderRoundPrompt(auto.question, builderPrev, next, cfg.maxRounds, ctxText, focus, methodology), 'builder', signal,
    (p) => { session.streaming.builder = { round: next, kind: p.kind, text: p.text } })
  const bOut = bRes.text
  delete session.streaming.builder
  pushEntry(session, 'builder', next, bOut)
  live?.onSide?.('builder', bOut)
  live?.onStart?.('challenger')
  // 同轮内仍传对方全文:挑战者必须能逐条引用原文(否则钢人化复述无从谈起)。
  const cRes = await driveResidentTurnWithMeta(pair.challenger, buildChallengerPrompt(auto.question, bOut, '', next, cfg.maxRounds, ctxText, focus, methodology), 'challenger', signal,
    (p) => { session.streaming.challenger = { round: next, kind: p.kind, text: p.text } })
  const cOut = cRes.text
  delete session.streaming.challenger
  pushEntry(session, 'challenger', next, cOut)
  live?.onSide?.('challenger', cOut)
  session.round = next
  ;(session as any)._lastParseMeta = { builder: bRes.meta, challenger: cRes.meta }
  return { round: next, builderOut: bOut, challengerOut: cOut, builderRelayChars: brief.briefChars }
}

/**
 * 单线开题:分叉会话里建构先写、挑战再写(串行,无互盲——挑战方能看到建构方原文)。
 * 驱动复用 driveResidentTurn(事件边界归因,同一会话里两段 turn 天然有序);
 * prompt 与 stepRoundResident 同形,只是载体从双会话换成单分叉。
 */
export async function stepOpenSingle(
  line: SingleThread,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ builderOpen: string; challengerOpen: string }> {
  const auto = requireAuto(session)
  const methodology = resolveMethodology(session.config.methodology)
  const lensObjs = lensObjsOf(session)
  const ctxText = auto.context ?? ''
  const agent = line.agent
  live?.onStart?.('builder')
  const builderOpen = await driveResidentTurn(agent, buildBuilderPrompt(auto.question, lensObjs, auto.questionType, ctxText, methodology), 'builder', signal,
    (p) => { session.streaming.builder = { round: 0, kind: p.kind, text: p.text } })
  delete session.streaming.builder
  pushEntry(session, 'builder', 0, builderOpen)
  live?.onSide?.('builder', builderOpen)
  live?.onStart?.('challenger')
  // 无互盲:挑战开题直接用地建构原文(同轮全文,逐条反驳有据可依)。
  const challengerOpen = await driveResidentTurn(agent, buildChallengerPrompt(auto.question, builderOpen, '', 0, session.config.maxRounds, ctxText, '', methodology), 'challenger', signal,
    (p) => { session.streaming.challenger = { round: 0, kind: p.kind, text: p.text } })
  delete session.streaming.challenger
  pushEntry(session, 'challenger', 0, challengerOpen)
  live?.onSide?.('challenger', challengerOpen)
  session.round = 0
  // 单线防呆豁免:同一会话单模型双角色,自报一致是必然(不是路由失效)。
  // 常驻/ one-shot 才查 isRouteIneffective(双路不同模型还报一致才是事故)。
  return { builderOpen, challengerOpen }
}

/**
 * 单线交锋一轮(串行 建构→挑战,同一分叉)。prompt 与 stepRoundResident 同形,
 * 只换载体:交棒载荷照样瘦身(ADR-0015),记忆在分叉事件流里,transcript 照落。
 */
export async function stepRoundSingle(
  line: SingleThread,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ round: number; builderOut: string; challengerOut: string; builderRelayChars: number }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  const next = session.round + 1
  if (next > cfg.maxRounds) throw new Error(`rounds-exhausted: maxRounds=${cfg.maxRounds}`)
  if (signal.aborted) throw new Error('aborted')
  const ctxText = auto.context ?? ''
  const prevRound = session.round
  const builderPrevRaw = prevRound === 0
    ? lastBy(session, 'builder', 0)
    : lastBy(session, 'challenger', prevRound)
  const brief = prevRound === 0 ? { text: builderPrevRaw, briefChars: builderPrevRaw.length } : slimHandoff(builderPrevRaw)
  const builderPrev = brief.text
  const focus = focusBlockOf(session)
  const agent = line.agent
  live?.onStart?.('builder')
  const bRes = await driveResidentTurnWithMeta(agent, buildBuilderRoundPrompt(auto.question, builderPrev, next, cfg.maxRounds, ctxText, focus, methodology), 'builder', signal,
    (p) => { session.streaming.builder = { round: next, kind: p.kind, text: p.text } })
  const bOut = bRes.text
  delete session.streaming.builder
  pushEntry(session, 'builder', next, bOut)
  live?.onSide?.('builder', bOut)
  live?.onStart?.('challenger')
  const cRes = await driveResidentTurnWithMeta(agent, buildChallengerPrompt(auto.question, bOut, '', next, cfg.maxRounds, ctxText, focus, methodology), 'challenger', signal,
    (p) => { session.streaming.challenger = { round: next, kind: p.kind, text: p.text } })
  const cOut = cRes.text
  delete session.streaming.challenger
  pushEntry(session, 'challenger', next, cOut)
  live?.onSide?.('challenger', cOut)
  session.round = next
  ;(session as any)._lastParseMeta = { builder: bRes.meta, challenger: cRes.meta }
  return { round: next, builderOut: bOut, challengerOut: cOut, builderRelayChars: brief.briefChars }
}

/**
 * 记一轮判定输入并给出停机结论(host 直驱与工具分步共用,ADR-0014 判定同源)。
 * 返回 'convergence'/'saturation' 表示应停机;null 表示继续。
 */
export function recordRoundAndJudge(
  session: DebateSession,
  round: number,
  builderOut: string,
  challengerOut: string,
  builderRelayChars = 0,
  exists?: (p: string) => boolean,
): StopReason | null {
  const prevCombined = round === 1
    ? [lastBy(session, 'builder', 0), lastBy(session, 'challenger', 0)].join('\n\n')
    : [lastBy(session, 'builder', round - 1), lastBy(session, 'challenger', round - 1)].join('\n\n')
  const record = toDebateRound(round, builderOut, challengerOut, prevCombined, builderRelayChars, exists, (session as any)._lastParseMeta, session.rounds[session.rounds.length - 1])
  ;(session as any)._lastParseMeta = undefined
  session.rounds.push(record)
  return evaluateStopDecision(session.rounds, session.config.maxRounds)
}

/** 取某角色某轮的最后输出。 */
function lastBy(session: DebateSession, role: 'builder' | 'challenger', round: number): string {
  for (let i = session.transcript.length - 1; i >= 0; i--) {
    const e = session.transcript[i]
    if (e.role === role && e.round === round) return e.text
  }
  return ''
}

/**
 * 第二步:交锋一轮(串行 A→B)。返回双方本轮输出(调用方负责进会话)。
 * 到达 maxRounds 后调用方应转制图,不再调本步。
 */
export async function stepRound(
  subagents: SubagentsLike,
  parent: ParentAgent,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ round: number; builderOut: string; challengerOut: string; builderRelayChars: number }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  const next = session.round + 1
  if (next > cfg.maxRounds) throw new Error(`rounds-exhausted: maxRounds=${cfg.maxRounds}`)
  if (signal.aborted) throw new Error('aborted')
  const ctxText = auto.context ?? ''
  const prevRound = session.round
  const builderPrevRaw = prevRound === 0
    ? lastBy(session, 'builder', 0)
    : lastBy(session, 'challenger', prevRound)
  // 与常驻路径同一条交棒规则(ADR-0015):首次全文,此后跨轮瘦身,保证两条驱动方式行为一致。
  const brief = prevRound === 0 ? { text: builderPrevRaw, briefChars: builderPrevRaw.length } : slimHandoff(builderPrevRaw)
  const builderPrev = brief.text
  // v4 焦点账本:上一轮挑战者的未决清单原样带进本轮,只谈这些。
  const focus = focusBlockOf(session)
  live?.onStart?.('builder')
  const bRes = await askSubagentWithRepair(subagents, parent, session.id, 'builder', buildBuilderRoundPrompt(auto.question, builderPrev, next, cfg.maxRounds, ctxText, focus, methodology), cfg.builder, signal)
  const bOut = bRes.text
  pushEntry(session, 'builder', next, bOut)
  live?.onSide?.('builder', bOut)
  live?.onStart?.('challenger')
  const cRes = await askSubagentWithRepair(subagents, parent, session.id, 'challenger', buildChallengerPrompt(auto.question, bOut, '', next, cfg.maxRounds, ctxText, focus, methodology), cfg.challenger, signal)
  const cOut = cRes.text
  pushEntry(session, 'challenger', next, cOut)
  live?.onSide?.('challenger', cOut)
  session.round = next
  ;(session as any)._lastParseMeta = { builder: bRes.meta, challenger: cRes.meta }
  return { round: next, builderOut: bOut, challengerOut: cOut, builderRelayChars: brief.briefChars }
}

/**
 * 第三步:制图(独立调用,只读实录)。返回制图原文;结构化地图暂不解析,map 返 null 占位
 * (v0.1 只产 markdown 文本,不返"四表全空"的空壳冒充解析结果)。
 */
export async function stepSynthesize(
  subagents: SubagentsLike,
  parent: ParentAgent,
  session: DebateSession,
  signal: AbortSignal,
  live?: StepLive,
): Promise<{ mapText: string; map: DebateMap | null }> {
  const cfg = session.config
  const methodology = resolveMethodology(cfg.methodology)
  const auto = requireAuto(session)
  live?.onStart?.('synthesizer')
  const prompt = buildSynthesizerPrompt(auto.question, renderTranscriptForSynthesizer(session.transcript), auto.questionType, methodology)
  let mapText = await askSubagent(subagents, parent, session.id, 'synthesizer', prompt, cfg.synthesizer, signal)
  if (!isSynthesisUsable(mapText)) {
    try {
      const repaired = await askSubagent(subagents, parent, session.id, 'synthesizer', buildSynthesizerRepairPrompt(String(mapText ?? '')), cfg.synthesizer, signal)
      mapText = isSynthesisUsable(repaired)
        ? repaired
        : buildStructuredSynthesisFallback({ question: auto.question, rounds: session.rounds, stopReason: session.stopReason, maxRounds: session.config.maxRounds, gapSpans: gapSpansOf(session) })
    } catch {
      mapText = buildStructuredSynthesisFallback({ question: auto.question, rounds: session.rounds, stopReason: session.stopReason, maxRounds: session.config.maxRounds, gapSpans: gapSpansOf(session) })
    }
  }
  pushEntry(session, 'synthesizer', cfg.maxRounds + 1, mapText)
  live?.onSide?.('synthesizer', mapText)
  // 结构化地图暂不解析:v0.1 只产 markdown 文本,map 置 null(不返空壳)。
  session.map = null
  session.mapText = mapText
  return { mapText, map: null }
}

/** 从开题输出里提取 MODEL: 回显行,用于防呆(路由未生效则停)。 */
/**
 * 模型自报回显:MODEL:<provider>/<model> 或 MODEL:unknown(模型按 prompt 如实说不知道)。
 * unknown 是"没信息"不是"相同信息"——防呆只看双方报出具体且相同的回显才判路由失效。
 */
export function extractModelEcho(text: string): string | null {
  const m = text.match(/MODEL:\s*([^\s]+)/)
  return m ? m[1] : null
}

/** 防呆:双方都报出具体回显、回显相同、但配置的路由不同 → 路由没生效。unknown 不参与判定。 */
export function isRouteIneffective(
  echoA: string | null,
  echoB: string | null,
  builder: { provider: string; model: string },
  challenger: { provider: string; model: string },
): boolean {
  if (echoA === null || echoB === null) return false
  if (echoA.toLowerCase() === 'unknown' || echoB.toLowerCase() === 'unknown') return false
  if (echoA !== echoB) return false
  return builder.model !== challenger.model || builder.provider !== challenger.provider
}

/**
 * 跑完整辩论循环(仅供单测:一次跑完开题+交锋+制图)。
 * 通过 ctx 上的 subagents 起 one-shot 子 agent,agentOptions 锁定模型。
 * 停机与 host 直驱同源:每轮 recordRoundAndJudge,convergence/saturation 即停,不跑满。
 */
export async function runDebateLoop(
  subagents: SubagentsLike,
  parent: ParentAgent,
  session: DebateSession,
  signal: AbortSignal,
): Promise<string> {
  await stepOpen(subagents, parent, session, signal)
  const max = session.config.maxRounds
  for (let r = 1; r <= max; r++) {
    if (signal.aborted) throw new Error('aborted')
    const { builderOut, challengerOut, builderRelayChars } = await stepRound(subagents, parent, session, signal)
    const verdict = recordRoundAndJudge(session, r, builderOut, challengerOut, builderRelayChars)
    if (verdict === 'convergence') {
      session.stopReason = 'convergence'
      break
    }
    if (verdict === 'saturation') {
      session.stopReason = 'saturation'
      break
    }
    if (r >= max) session.stopReason = 'maxRounds'
  }
  const { mapText } = await stepSynthesize(subagents, parent, session, signal)
  return mapText
}

export default {
  // tools/subagents/agents/agentPresets 必须声明 inject,否则属性读取抛错(09-24 实测根因)。
  // tools 给唯一 hold 工具(ADR-0027)用:占位 turn 本体,不进 inject 就读不到。
  inject: ['webServer', 'tools', 'subagents', 'agents', 'agentPresets'],
  apply(ctx: Context) {
    const routes: Array<{ kind: 'exact' | 'prefix'; path: string; handler: (req: DebateHttpRequest, res: DebateHttpResponse) => void | Promise<void> }> = [
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/start',
        handler: async (req, res) => {
          const body = await readJsonBody(req)
          const parsed = normalizeConfig(body)
          if ('error' in parsed) return writeJson(res, { ok: false, error: parsed.error })
          const session: DebateSession = {
            id: newId(),
            config: parsed.config,
            status: 'running',
            round: -1,
            transcript: [],
            map: null,
            mapText: null,
            error: null,
            errorRecord: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            mirrorToChat: false,
            progress: '建单成功,后台启动中…',
            mirrorCount: 0,
            mirrorError: null,
            parentSid: null,
            stopReason: null,
            rounds: [],
            mode: 'oneShot',
            residentError: 'not-attempted',
            cageNote: null,
            interruptedAt: null,
            parentBusy: null,
            streaming: {},
            decisionSummary: null,
            reportRel: null,
            persistError: null,
            reportError: null,
            sweepError: null,
            sweptSessions: [],
            restored: false,
          }
          session.flush = () => schedulePersist(ctx, session)
          // 气泡会话归属:建单就把发起会话记下(哪怕后续 sid 对不上、降级为自建 parent,
          // 气泡也只属于它,不会飘到别的会话)。客户端据此做会话域过滤与结束态清理/替换。
          session.parentSid = typeof body.sid === 'string' && body.sid.trim() !== '' ? body.sid.trim() : null
          // targetCwd 存在性 fail fast:用户填错路径不等开题才挂,建单即报。
          // fs 探针用动态 import(宿主 node 直跑;vitest 下 import 失败则跳过校验,覆盖逻辑由单测保证)。
          if (parsed.config.targetCwd) {
            try {
              const fs = await import('node:fs') as unknown as { existsSync(p: string): boolean }
              if (!fs.existsSync(parsed.config.targetCwd)) {
                return writeJson(res, { ok: false, error: `targetCwd 不存在:${parsed.config.targetCwd}` })
              }
            } catch { /* 探针不可用时放行,运行时 cwd 缺失由 agent 侧报错 */ }
          }
          sessions.set(session.id, session)
          // 钳制留痕:用户填的轮数被上限压过时,第一条 progress 就明说(静默丢配置比报错更糟)。
          if (parsed.config.note !== undefined) {
            session.progress = parsed.config.note
          }
          // v0.3:建单即后台直驱,不再经过输入框触发语。hint=输入框问题快照,sid=当前会话 id。
          // cwd=面板从 useSessions 读来的会话工作区(host 侧 Web 会话不可见,只能面板传):
          // 最可信,直接定 targetCwd,辩手读得到本工程文件。
          const hint = typeof body.hint === 'string' ? body.hint : ''
          const sid = typeof body.sid === 'string' ? body.sid : ''
          const cwd = typeof body.cwd === 'string' ? body.cwd.trim() : ''
          if (cwd !== '' && !parsed.config.targetCwd) parsed.config.targetCwd = cwd
          const ctl = new AbortController()
          controllers.set(session.id, ctl)
          void runHostDebate(ctx, session, hint, sid, ctl.signal)
          return writeJson(res, { ok: true, id: session.id })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/active',
        handler: async (req: DebateHttpRequest, res) => {
          // 面板刷新/重开/切会话回归后找回本会话辩论:优先运行中,否则最近一局。
          // 按 sid 过滤:辩论是会话域的,在别的会话里不能把本会话的辩论面板自动弹回来。
          const body = await readJsonBody(req)
          const sid = typeof body.sid === 'string' ? body.sid.trim() : ''
          const scoped = [...sessions.values()]
            .filter((s) => sid === '' || s.parentSid === sid)
            .sort((a, b) => b.updatedAt - a.updatedAt)
          const active = scoped.find((s) => s.status === 'running') ?? scoped[0] ?? null
          return writeJson(res, { ok: true, id: active?.id ?? null, parentSid: active?.parentSid ?? null, status: active?.status ?? null, progress: active?.progress ?? null })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/version',
        handler: async (_req, res) => {
          // 版本真值:面板拿 running 显示徽标,拿 stale/reason 提示"需重启宿主"。
          // 旧进程没有这条路由(404),面板据此也能判定"后台是旧的"。
          const facts = await versionFacts()
          const verdict = assessVersions(facts)
          return writeJson(res, {
            ok: true,
            ...facts,
            ...verdict,
            // 占位工具注册实况:静默失败会让整条前台占位链消失,必须一眼可见。
            holdTool: { name: HOLD_TOOL_NAME, registered: holdToolRegistered, error: holdToolError },
          })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/refine-question',
        handler: async (req, res) => {
          const body = await readJsonBody(req)
          const question = typeof body.question === 'string' ? body.question.trim() : ''
          const sid = typeof body.sid === 'string' ? body.sid : ''
          if (question === '') return writeJson(res, { ok: false, error: 'question required' })
          if (isHoldControlText(question)) return writeJson(res, { ok: false, error: 'hold-prompt-as-question:这是系统占位指令,不是辩题' })
          const get = (ctx as unknown as { get(name: string): unknown }).get.bind(ctx)
          const subagents = get('subagents') as SubagentsLike | undefined
          const agents = get('agents') as AgentsLike | undefined
          if (!subagents) return writeJson(res, { ok: false, error: 'subagents service unavailable' })
          const routeRaw = body.route as { provider?: unknown; model?: unknown } | undefined
          const route = typeof routeRaw?.provider === 'string' && typeof routeRaw?.model === 'string'
            ? { provider: routeRaw.provider, model: routeRaw.model }
            : DEFAULT_CONFIG.synthesizer
          // startActivation 要求 parent 是 agents 表里的精确活体(agents.get(parent.id) === parent),
          // 且 parent.id 必须可用。优先复用 sid 指向的活体;不满足就自建一个专供只读提炼,用完即 dispose。
          // 绝不借用别的会话的 agent:它们的 id 可能是 session-only 视图,会在 startActivation 里炸
          // "Cannot read properties of undefined (reading 'id')"。
          let parent: ParentAgent | undefined
          if (sid !== '') {
            try {
              const got = (agents?.get(sid) ?? undefined) as ParentAgent | undefined
              if (got?.session && typeof (got as { id?: unknown }).id === 'string' && agents?.get(got.id as string) === got) parent = got
            } catch { /* 取不到走自建 */ }
          }
          let refineOwned: { dispose(): Promise<void> } | null = null
          if (!parent && agents) {
            try {
              const full = await createFullParent(ctx, agents, `se-refine-parent-${Date.now().toString(36)}`, route, AbortSignal.timeout(25_000))
              refineOwned = { dispose: full.dispose }
              parent = full.agent
            } catch (e) {
              const why = e instanceof Error ? e.message : String(e)
              return writeJson(res, { ok: false, error: `no-live-agent:自建提炼 parent 失败(${why}),请先打开一个会话再试` })
            }
          }
          if (!parent || !parent.session) return writeJson(res, { ok: false, error: 'no-live-agent:agents 服务不可用,无法优化提示词' })
          // 提炼器需要当前会话的真实历史来消解指代;parent 可能是为调用自建的空会话,
          // 此时按 sid 从活体/持久化层读真实发起会话的事件(与 runHostDebate 同源)。
          let historyEvents = readParentEvents(parent)
          if (refineOwned !== null && sid !== '') {
            const evs = await readSessionEventsById(ctx, sid)
            if (evs.length > 0) historyEvents = evs
          }
          const baseAuto = resolveAuto(historyEvents, question)
          const ctl = new AbortController()
          let timedOut = false
          const timer = setTimeout(() => { timedOut = true; ctl.abort() }, 25_000)
          try {
            // 'spawn' 子 agent 完全不继承父会话上下文,必须把历史摘要写进 prompt 本体。
            const contextLines = baseAuto.context.split('\n').filter((l) => l.trim() !== '' && l.trim() !== '---').slice(-20).join('\n')
            const prompt = buildQuestionRefinePrompt({
              candidate: question,
              context: contextLines,
              fallbackQuestion: baseAuto.question,
            })
            const raw = await askSubagent(subagents, parent, `se-refine-${Date.now().toString(36)}`, 'builder', prompt, route, AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]))
            const refined = validateRefinedQuestion(raw, question)
            const out: NonNullable<DebateConfig['auto']> = refined === null || refined === question
              ? { ...baseAuto, question: '' }
              : { ...baseAuto, question: refined, questionType: classifyQuestion(refined).questionType, lenses: classifyQuestion(refined).lenses }
            if (out.question === '') return writeJson(res, { ok: false, error: 'AI 未返回有效的新表述(超时或输出不合规),请重试或手工修改论题' })
            if (out.question === question) return writeJson(res, { ok: false, error: 'AI 未能给出更好的表述,请手工修改论题后重试' })
            return writeJson(res, { ok: true, question: out.question, questionType: out.questionType })
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            return writeJson(res, { ok: false, error: timedOut ? '优化超时(25s),请重试或手工修改论题' : `优化失败:${msg}` })
          } finally {
            clearTimeout(timer)
            if (refineOwned) { try { await refineOwned.dispose() } catch { /* 回收失败不影响提炼结果 */ } }
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/state',
        handler: async (req, res) => {
          const body = await readJsonBody(req)
          const session = sessions.get(String(body.id ?? ''))
          if (!session) return writeJson(res, { ok: false, error: 'unknown-id' })
          const gates = evaluateStopGates(session.rounds, session.config.maxRounds)
          return writeJson(res, {
            ok: true,
            id: session.id,
            status: session.status,
            round: session.round,
            transcript: session.transcript,
            auto: session.config.auto ? {
              question: session.config.auto.question,
              questionType: session.config.auto.questionType,
              lenses: session.config.auto.lenses.length,
              contextChars: session.config.auto.context.length,
              targetCwd: session.config.targetCwd ?? null,
              maxRounds: session.config.maxRounds,
            } : undefined,
            mapText: session.mapText,
            map: session.map,
            error: session.error,
            errorRecord: session.errorRecord ?? null,
            progress: session.progress,
            mirrorCount: session.mirrorCount,
            mirrorError: session.mirrorError,
            parentSid: session.parentSid,
            placeholderRaised: session.placeholderRaised ?? undefined,
            stopReason: session.stopReason,
            stopReasonText: stopReasonText(session),
            stage: computeDebateStage(session.rounds, session.status),
            unmetGates: gates.unmet,
            rounds: session.rounds,
            mode: session.mode,
            residentError: session.residentError,
            cageNote: session.cageNote,
            interruptedAt: session.interruptedAt,
            parentBusy: session.parentBusy,
            streaming: session.streaming,
            decisionSummary: session.decisionSummary,
            // 持久化可观测性:结论文档路径 + 两条独立的失败原因(null=没出问题)。
            reportRel: session.reportRel,
            reportPath: session.reportRel !== null && session.config.targetCwd
              ? `${session.config.targetCwd.replace(/[\\/]+$/, '')}/${session.reportRel}`
              : null,
            persistError: session.persistError,
            reportError: session.reportError,
            restored: session.restored,
          })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/history',
        handler: async (req, res) => {
          // 历史局一览(含磁盘恢复的):id 能被面板重新打开,unknown-id 不再是终点。
          // 辩论是会话域的:带 sid 时只列该发起会话的历史局,避免从别的会话点到不属于它的辩论。
          const body = await readJsonBody(req)
          const sid = typeof body.sid === 'string' ? body.sid.trim() : ''
          const list = [...sessions.values()]
            .filter((s) => sid === '' || s.parentSid === sid)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 50)
            .map((s) => ({
              id: s.id,
              parentSid: s.parentSid,
              question: s.config.auto?.question ?? '',
              status: s.status,
              round: s.round,
              stopReason: s.stopReason,
              createdAt: s.createdAt,
              restored: s.restored,
              reportRel: s.reportRel,
              targetCwd: s.config.targetCwd ?? null,
              transcriptEntries: s.transcript.length,
            }))
          return writeJson(res, { ok: true, count: list.length, sessions: list })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/stop',
        handler: async (req, res) => {
          const body = await readJsonBody(req)
          const session = sessions.get(String(body.id ?? ''))
          if (!session) return writeJson(res, { ok: false, error: 'unknown-id' })
          // v0.3:先 abort 后台任务,再兜底置 stopped(任务退出时自己会收 controllers)。
          try { controllers.get(session.id)?.abort() } catch { /* 忽略 */ }
          if (session.status === 'running') {
            // S17 打断标记:停在 transcript 哪,面板照此画线。
            session.interruptedAt = interruptMarkOf(session.transcript, session.round)
            session.status = 'stopped'
            session.updatedAt = Date.now()
            session.flush?.()
          }
          return writeJson(res, { ok: true, id: session.id, status: session.status })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/interrupt',
        handler: async (req, res) => {
          // S17 一键双停:先停 parent turn(keepInbox 留住用户刚说的话),后 abort 后台 debate。
          // 只做"停两边",不做"续跑"——续跑是下一跳,本跳只保证停得干净、transcript 可映射。
          const body = await readJsonBody(req)
          const session = sessions.get(String(body.id ?? ''))
          if (!session) return writeJson(res, { ok: false, error: 'unknown-id' })
          const plan = interruptPlanOf(session.parentSid)
          let parentStopped = false
          let parentError: string | null = null
          if (session.parentSid) {
            try {
              const agents = (ctx as unknown as { get(name: string): unknown }).get('agents') as
                | { get(id: string): { cancel?: (cause: unknown, opts?: unknown) => void } | undefined }
                | undefined
              const parent = agents?.get(session.parentSid)
              if (parent && typeof parent.cancel === 'function') {
                parent.cancel({ kind: plan.cancelKind }, { keepInbox: plan.keepInbox })
                parentStopped = true
              } else {
                parentError = parent ? 'no-cancel' : 'no-live-parent'
              }
            } catch (e) {
              parentError = e instanceof Error ? e.message : String(e)
            }
          } else {
            // 自建 parent 的局:前台本来就没占位 turn(placeholderRaised=false),
            // 双停只剩后台 abort,前台无事可停——记可读原因,不是报错。
            parentError = interruptParentErrorOf(session.parentSid, session.placeholderRaised)
          }
          try { controllers.get(session.id)?.abort() } catch { /* 忽略 */ }
          if (session.status === 'running') {
            session.interruptedAt = interruptMarkOf(session.transcript, session.round)
            session.status = 'stopped'
            session.updatedAt = Date.now()
            session.flush?.()
          }
          return writeJson(res, { ok: true, id: session.id, status: session.status, parentStopped, parentError })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/debug-child-tools',
        handler: async (req, res) => {
          // 真探针:起一个一次性子 agent,让它自己报手里有什么工具。
          // 读注册表只能看到 host 视角,子 agent 的真实工具集以它自己的回答为准。
          // body: { sid } (parent 会话 id;不传则用第一个活体;无活体则自建满血 parent)。
          // 零业务成本:只问工具表,不跑辩论。自建 parent 用完即 dispose。
          // one-shot 经 startActivation 起,请求体不接受 toolFilter,因此探针恒为满血视角:
          // 带笼子 agent 视角请看常驻 setup 那条线(ADR-0022)。caged=true 仍接受但不再带笼,
          // 回包 cage 记 null,免得调用方以为看到了笼内视角。
          let owned: { dispose(): Promise<void> } | null = null
          try {
            const body = await readJsonBody(req)
            const agents = ctx.get('agents') as AgentsLike | undefined
            const subagents = ctx.get('subagents') as SubagentsLike | undefined
            if (!agents || !subagents) return writeJson(res, { ok: false, error: 'agents/subagents unavailable' })
            const sid = typeof body.sid === 'string' ? body.sid : ''
            let parent = (sid !== '' ? agents.get(sid) : undefined) as ParentAgent | undefined
            if (!parent || !(parent as ParentAgent).session) {
              const live = agents.list() ?? []
              parent = live.find((a) => ((a as ParentAgent)?.session?.id)) as ParentAgent | undefined
            }
            let selfBuilt = false
            let presetId: string | null = null
            if (!parent || !parent.session) {
              const full = await createFullParent(ctx, agents, `se-probe-${Date.now().toString(36)}`, DEFAULT_CONFIG.synthesizer, AbortSignal.timeout(180000))
              owned = { dispose: full.dispose }
              parent = full.agent
              selfBuilt = true
              presetId = full.presetId
            }
            if (!parent || !parent.session) return writeJson(res, { ok: false, error: 'no live parent' })
            const ctl = new AbortController()
            const timer = setTimeout(() => ctl.abort(), 120000)
            const caged = (body as { caged?: unknown }).caged === true
            try {
              const run = await subagents.startActivation({
                provider: 'spawn',
                label: 'se-debug-child-tools',
                parent,
                prompt: [{
                  type: 'text',
                  text: '你是工具盘点员。只做一件事:列出你当前能调用的所有工具名,一行一个,不要解释,不要调用任何工具,不要输出别的。',
                } as TextContentBlock],
                signal: ctl.signal,
                delivery: 'caller',
              })
              try {
                const result = await run.result
                return writeJson(res, {
                  ok: true,
                  parentSid: parent.session.id,
                  selfBuilt,
                  presetId,
                  caged,
                  cage: null,
                  cageNote: caged ? 'startActivation 不接受 toolFilter,探针恒为满血视角(笼只挂常驻 setup)' : null,
                  stopReason: result.stopReason,
                  childTools: textOf(result.output),
                })
              } finally {
                await run.dispose()
              }
            } finally {
              clearTimeout(timer)
            }
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          } finally {
            if (owned) {
              try { await owned.dispose() } catch { /* 探针自建 parent 回收失败不影响结果 */ }
            }
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/debug',
        handler: async (_req, res) => {
          // 自检:host 视角的工具表(curl 即判,不用进 GUI)。本插件不注册任何模型工具。
          try {
            const tools = (ctx as unknown as { get(name: string): unknown }).get('tools') as { schemas?: (scope?: unknown) => Array<{ name?: unknown }> } | undefined
            const all = tools?.schemas?.() ?? []
            const names = all.map((t) => t.name).filter((n): n is string => typeof n === 'string')
            return writeJson(res, { ok: true, tools: names })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/debug-resume',
        handler: async (req, res) => {
          // 诊断:尝试按 sid 恢复活体(5s 超时),判断是会话文件/写入句柄卡住还是面板 sid 问题。
          const body = await readJsonBody(req)
          const sid = typeof body.sid === 'string' ? body.sid : ''
          const agents = ctx.get('agents') as AgentsLike | undefined
          if (sid === '' || !agents?.resume) return writeJson(res, { ok: false, error: 'sid or resume unavailable' })
          const ctl = new AbortController()
          const timer = setTimeout(() => ctl.abort(new Error('probe-timeout-5s')), 5_000)
          try {
            const r = await agents.resume({ resumeSessionId: sid })
            const out = { ok: true, agentId: (r.agent as { id?: string })?.id }
            await r.dispose()
            return writeJson(res, out)
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : null })
          } finally {
            clearTimeout(timer)
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/debug-agent',
        handler: async (req, res) => {
          // 自检:host 能否按 sid 拿到活体 parent(零模型成本,不起子 agent)。
          // 不传 sid 则列出所有活体 agent id,供 curl 探针取一个真实 sid 跑全链路。
          // 传 sid 则加报 parent 的 composition(preset/cwd):子 agent 继承 parent 的 preset 再收窄,parent 残则子必残。
          try {
            const body = await readJsonBody(req)
            const agents = ctx.get('agents') as {
              get(id: string): { session?: { id: string; header?: Record<string, unknown> }; ctx?: { get(name: string): unknown } } | undefined
              list(): Array<{ session?: { id: string } }>
            } | undefined
            if (!agents) return writeJson(res, { ok: false, error: 'agents service unavailable' })
            const live = agents.list().map((a) => a.session?.id ?? '?')
            // 同时报 sessions 表活体(web 端持有写句柄却没注册 agent 时,镜像只能靠它)。
            const ss = ctx.get('sessions') as { get?: (id: string) => unknown; store?: { keys?: () => Iterable<string> } } | undefined
            const keys = ss?.store?.keys
            const liveSessions = typeof keys === 'function' ? [...keys.call(ss?.store)] : []
            const sp = ctx.get('sessionPersistence') as { tracker?: { writers?: Map<string, unknown> } } | undefined
            const writers = sp?.tracker?.writers
            const sid = typeof body.sid === 'string' ? body.sid : ''
            const sessionLive = sid !== '' ? ss?.get?.(sid) !== undefined : false
            if (sid === '') return writeJson(res, { ok: true, live, liveSessions, writerIds: writers ? [...writers.keys()] : [] })
            const parent = agents.get(sid)
            const writerEntry = writers?.get(sid)
            const claimOnly = writerEntry === null
            const writerInfo = writerEntry != null && typeof writerEntry === 'object'
              ? { ctor: (writerEntry as { constructor?: { name?: string } }).constructor?.name, state: (writerEntry as { state?: unknown }).state }
              : null
            if (!parent?.session) {
              const historyCount = (await readSessionEventsById(ctx, sid)).length
              return writeJson(res, { ok: true, live, resolved: false, sessionLive, claimOnly, writerInfo, historyCount })
            }
            const header = (parent.session.header ?? {}) as Record<string, unknown>
            let scopeTools: string[] | null = null
            let scopeError: string | null = null
            try {
              const tools = parent.ctx?.get('tools') as
                | { schemas?: (scope?: unknown) => Array<{ name?: unknown }> }
                | undefined
              // scope 传 agent 本人(不是 agent.ctx):schemas 按 agent 视角做 chainLayers 解析。
              const all = tools?.schemas?.(parent) ?? []
              scopeTools = all
                .map((t) => t.name)
                .filter((n): n is string => typeof n === 'string')
                .sort()
            } catch (e) {
              scopeError = e instanceof Error ? e.message : String(e)
            }
            return writeJson(res, {
              ok: true,
              live,
              resolved: true,
              preset: header.agentPreset ?? null,
              cwd: header.cwd ?? null,
              delegationDepth: header.delegationDepth ?? null,
              scopeToolCount: scopeTools?.length ?? null,
              scopeTools,
              scopeError,
            })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/debug-sessions',
        handler: async (_req, res) => {
          // 自检:内存里所有 debate 会话的状态一览(定位"面板有局、host 无局"的分叉)。
          try {
            const list: Array<Record<string, unknown>> = []
            for (const s of sessions.values()) {
              const streams: Record<string, string> = {}
              for (const k of Object.keys(s.streaming)) {
                const v = s.streaming[k]
                streams[k] = v.kind + ':' + String(v.text.length) + '字'
              }
              list.push({
                id: s.id,
                status: s.status,
                round: s.round,
                tr: s.transcript.length,
                mode: s.mode,
                progress: s.progress,
                error: s.error,
                targetCwd: s.config.targetCwd ?? null,
                createdAt: s.createdAt,
                streaming: streams,
                reportRel: s.reportRel,
                persistError: s.persistError,
                reportError: s.reportError,
                restored: s.restored,
              })
            }
            return writeJson(res, { ok: true, count: list.length, sessions: list })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      // ── 跨仓任务(task)路由(ADR-0025):scan/build/launch/report/collect/stop
      // + recommend(ADR-0028:按任务描述推荐涉及仓,模型只给推荐、人审核)。
      // 全部参数显式,不从调用会话 cwd 推导;模板真身仍在各编排库(templateDir/模板文本显式传)。
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/version',
        handler: async (_req, res) => {
          const facts = await versionFacts()
          return writeJson(res, { ok: true, version: BUILD_VERSION, ...facts })
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/recommend',
        handler: async (req, res) => {
          // 涉及仓推荐(ADR-0028):按任务描述从扫描到的仓里挑涉及仓。
          // 模型只给推荐 + 理由 + 简短标题,面板预勾选后必须经用户审核;
          // 判不出/调用失败一律 ok:false,面板回退空选 + 提示手勾,不阻塞。
          let owned: { dispose(): Promise<void> } | null = null
          try {
            const body = await readJsonBody(req)
            const description = typeof body.description === 'string' ? body.description.trim() : ''
            const repos = Array.isArray(body.repos) ? body.repos as Array<Record<string, unknown>> : []
            if (description === '') return writeJson(res, { ok: false, error: 'description required' })
            if (repos.length === 0) return writeJson(res, { ok: false, error: 'repos required' })
            const known = repos
              .filter((r) => (r.kind === 'repo' || r.kind === 'part') && typeof r.relPath === 'string')
              .map((r) => ({
                relPath: String(r.relPath),
                kind: String(r.kind),
                absPath: typeof r.absPath === 'string' ? r.absPath : '',
              }))
            for (const r of known) {
              try {
                assertTaskAscii(r.relPath, 'repos[].relPath')
              } catch (e) {
                return writeJson(res, { ok: false, error: `repos[].relPath 非 ASCII(${r.relPath}):${e instanceof Error ? e.message : String(e)}` })
              }
            }
            if (known.length === 0) {
              const kinds = repos.map((r) => `${String((r as Record<string, unknown>).relPath ?? '?')}:${String((r as Record<string, unknown>).kind ?? '?')}`).join(', ')
              return writeJson(res, { ok: false, error: `no recommendable repos(全是 external/unknown):${kinds.slice(0, 300)}` })
            }
            const agents = ctx.get('agents') as AgentsLike | undefined
            const subagents = ctx.get('subagents') as SubagentsLike | undefined
            if (!agents || !subagents) return writeJson(res, { ok: false, error: 'agents/subagents unavailable' })
            const sid = typeof body.sid === 'string' ? body.sid : ''
            // parent 三段式(照抄 runHostDebate):sid 直取 → 兜底活体 → 自建满血。
            // fake ctx 下 agents 可能缺 get/list,全程 try 兜底,最终走自建。
            let parent: ParentAgent | undefined
            if (sid !== '') {
              try {
                const got = (agents as AgentsLike | undefined)?.get(sid) as ParentAgent | undefined
                if (got?.session) parent = got
              } catch { /* 取不到走兜底 */ }
            }
            if (!parent?.session && agents) {
              try {
                const live = (agents as AgentsLike).list() ?? []
                const first = live.find((a) => (((a as unknown) as ParentAgent)?.session?.id)) as ParentAgent | undefined
                if (first?.session) parent = first
              } catch { /* 兜底失败则走自建 */ }
            }
            if (!parent || !parent.session) {
              const full = await createFullParent(ctx, agents, `se-recommend-${Date.now().toString(36)}`, DEFAULT_CONFIG.synthesizer, AbortSignal.timeout(180000))
              owned = { dispose: full.dispose }
              parent = full.agent
            }
            if (!parent || !parent.session) return writeJson(res, { ok: false, error: 'no live parent' })
            // 候选仓自述(ADR-0030):只给仓名模型无从判断,补一行 description/README/目录。
            const descs = await describeRepos(
              known.filter((r) => r.absPath !== '').map((r) => ({ relPath: r.relPath, absPath: r.absPath })),
              taskDescDeps(),
            )
            const list = known
              .map((r) => (descs[r.relPath] ? `- ${r.relPath} (${r.kind}) — ${descs[r.relPath]}` : `- ${r.relPath} (${r.kind})`))
              .join('\n')
            const parentRoot = typeof body.parentRoot === 'string' ? body.parentRoot.trim() : ''
            const prompt = [
              '你是分仓员。按任务描述，从候选仓里挑出这次工作会改写/清理到的仓，并给出任务英文缩写。',
              '只输出一段 JSON，不要解释，不要调用任何工具，不要输出别的：',
              '{"recommended": ["仓路径1", ...], "reasons": {"仓路径1": "一句话理由", ...}, "title": "任务简短标题(20字内)", "slug": "任务英文缩写"}',
              // 只有一件事:选集合。数量不是判断标准——1 个、几个、全部都可能(ADR-0030)。
              '数量不是判断标准：可以是 1 个、几个、或全部候选，只看"这活会不会动到它"。',
              '例：修某仓的 bug → 只选那个仓；清理父目录下各仓的 .tmp → 全部候选（各自的都要清）；',
              '只补某仓 README → 只选那个仓；与所有候选都毫不相干 → 空数组。',
              // slug 由模型拟,因为它看得懂任务而正则看不懂中文(ADR-0033)。
              'slug 规则：2-3 个英文词、小写、短横线连接、不超过 20 个字符、看得出任务内容，',
              '如 cleanup-tmp / fix-shim-naming / upgrade-deps；不要中文、不要拿仓库名当任务。',
              '仓路径必须原样抄候选的路径；title 是给人看的一句话。每个候选后的破折号是它的自述。',
              ...(parentRoot !== '' ? ['', `父目录（候选仓都在它下面）：${parentRoot}`] : []),
              '',
              '任务描述：',
              description,
              '',
              '候选仓：',
              list,
            ].join('\n')
            const ctl = new AbortController()
            const timer = setTimeout(() => ctl.abort(), 120000)
            try {
              const run = await subagents.startActivation({
                provider: 'spawn',
                label: 'se-task-recommend',
                parent,
                prompt: [{ type: 'text', text: prompt } as TextContentBlock],
                signal: ctl.signal,
                delivery: 'caller',
              })
              try {
                const started = Date.now()
                const result = await run.result
                const raw = textOf(result.output)
                const finish = (payload: Record<string, unknown>, ok: boolean, recommended: string[], error?: string): void => {
                  pushRecommendLog({
                    at: new Date().toISOString(),
                    description,
                    candidates: known.map((r) => r.relPath),
                    descriptors: descs,
                    ok,
                    error,
                    stopReason: result.stopReason,
                    rawLen: raw.length,
                    raw,
                    recommended,
                    elapsedMs: Date.now() - started,
                  })
                  writeJson(res, { ...payload, candidates: known.map((r) => r.relPath), descriptors: descs })
                }
                if (result.stopReason !== 'completed') {
                  return finish({
                    ok: false, error: `recommend subagent: ${result.stopReason}`,
                    stopReason: result.stopReason, rawLen: raw.length, rawHead: raw.slice(0, 200),
                  }, false, [], `stopReason=${result.stopReason}`)
                }
                let cleaned
                try {
                  cleaned = parseRecommendText(raw, known)
                } catch (e) {
                  return finish({
                    ok: false, error: e instanceof Error ? e.message : String(e),
                    stopReason: result.stopReason, rawLen: raw.length, rawHead: raw.slice(0, 400),
                  }, false, [], e instanceof Error ? e.message : String(e))
                }
                // 空推荐即失败(ADR-0029):模型真给了空或全被过滤,对用户都是"没挑出来"。
                // 说明白是哪种(ADR-0030):候选清单 + 原文头一起回,面板直接展示原因。
                if (cleaned.recommended.length === 0) {
                  return finish({
                    ok: false,
                    error: 'AI 认为候选里没有相关仓(模型回空)',
                    stopReason: result.stopReason, rawLen: raw.length, rawHead: raw.slice(0, 400),
                    knownCount: known.length,
                  }, false, [], 'recommended=[]')
                }
                return finish({ ok: true, ...cleaned, stopReason: result.stopReason, rawLen: raw.length }, true, cleaned.recommended)
              } finally {
                await run.dispose()
              }
            } finally {
              clearTimeout(timer)
            }
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          } finally {
            if (owned) {
              try { await owned.dispose() } catch { /* 自建 parent 回收失败不影响结果 */ }
            }
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/recommend/log',
        handler: async (req, res) => {
          // 推荐排障(ADR-0030):最近 N 次尝试的完整现场(描述/候选/自述/原文/结论)。
          // 与 /api/debug* 同性质:只读、无副作用,调试时不依赖界面复述。
          try {
            const body = await readJsonBody(req)
            const limit = typeof body.limit === 'number' ? body.limit : undefined
            return writeJson(res, { ok: true, entries: readRecommendLog(limit) })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/models',
        handler: async (_req, res) => {
          // 面板下拉数据(ADR-0032):provider/model 由 llm 服务给出,人只做选择。
          // llm 是宿主注册的 Context 服务(Context.llm: LlmRuntime),取不到即接线缺陷,
          // 一律 ok:false 报出来——不做"退化手输"那种藏故障的兜底。
          // 单个 provider 的 listModels 抛错同样带 provider 名回错误(适配器可能不广告清单)。
          const out: {
            ok: boolean
            providers: Array<{ id: string; name: string }>
            models: Array<{ provider: string; id: string; name: string }>
            providerErrors: Array<{ provider: string; error: string }>
            current: { provider: string; model: string } | null
            error?: string
          } = { ok: false, providers: [], models: [], providerErrors: [], current: null }
          try {
            const llm = ctx.get('llm') as
              | {
                listProviders(): Array<{ id?: string; name?: string }>
                listModels(p: string): Promise<Array<{ id?: string; name?: string }>>
              }
              | undefined
            if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
              return writeJson(res, {
                ...out,
                error: 'llm 服务不可用(应为 Context.llm: LlmRuntime)——provider/model 列表无从获取',
              })
            }
            for (const p of llm.listProviders()) {
              const id = String(p?.id ?? '')
              if (id === '') continue
              out.providers.push({ id, name: String(p?.name ?? id) })
            }
            for (const p of out.providers) {
              try {
                for (const m of await llm.listModels(p.id)) {
                  const id = String(m?.id ?? '')
                  if (id === '') continue
                  out.models.push({ provider: p.id, id, name: String(m?.name ?? id) })
                }
              } catch (e) {
                // 适配器不广告模型是合法情形(目录仅供选择,路由不依赖它):点名报出,不静默。
                out.providerErrors.push({ provider: p.id, error: e instanceof Error ? e.message : String(e) })
              }
            }
            const dm = ctx.get('agentDefaultModel') as { currentSelection?: () => { provider?: string; model?: string } } | undefined
            const sel = dm?.currentSelection?.()
            if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string') {
              out.current = { provider: sel.provider, model: sel.model }
            }
            out.ok = true
          } catch (e) {
            out.ok = false
            out.error = e instanceof Error ? e.message : String(e)
          }
          return writeJson(res, out)
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/scan',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const parentRoot = body.parentRoot
            if (typeof parentRoot !== 'string' || parentRoot === '') throw new Error('parentRoot required')
            assertTaskAscii(parentRoot, 'parentRoot')
            const externalNames = Array.isArray(body.externalNames) ? body.externalNames as string[] : undefined
            const out = await scanParent(parentRoot as string, taskDefaultDeps(), externalNames ? { externalNames } : {})
            return writeJson(res, { ok: true, ...out })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/build',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const { slug, title, tasksRoot, baselines, parentRoot: bodyParentRoot } = body as Record<string, unknown>
            const involved = (body as Record<string, unknown>).involved
            if (typeof slug !== 'string' || slug === '') throw new Error('slug required')
            if (!Array.isArray(involved) || involved.length === 0) throw new Error('involved required')
            if (typeof tasksRoot !== 'string' || tasksRoot === '') throw new Error('tasksRoot required')
            assertTaskAscii(slug, 'slug')
            assertTaskAscii(tasksRoot as string, 'tasksRoot')
            for (const repo of involved as unknown[]) assertTaskAscii(String(repo), 'involved[]')
            // parentRoot 显式给出时即验 involved 落点存在(路径映射错第一时间暴露,
            // 不等到 launch 才发现拉错仓);不给则不验。skipInvolvedCheck 显式绕过(测试用)。
            if (!(body as Record<string, unknown>).skipInvolvedCheck
              && typeof bodyParentRoot === 'string' && bodyParentRoot !== '') {
              assertTaskAscii(bodyParentRoot, 'parentRoot')
              const missing = [...(involved as unknown[]).map(String)]
                .filter((r, i, a) => a.indexOf(r) === i)
                .map((r) => ({ repo: r, cwd: path.join(bodyParentRoot, ...r.split('/')) }))
                .filter(({ cwd }) => {
                  try {
                    return !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()
                  } catch { return false }
                })
                .map(({ repo }) => repo)
              if (missing.length > 0) {
                throw new Error(`involved not found under parentRoot ${bodyParentRoot}: ${missing.join(', ')}`)
              }
            }
            // 同秒重调(时间戳唯一):先定唯一 stamp 再渲染材料,version 与目录名同源不錯位。
            // fs/path 走顶部静态导入(ESM 构建,禁用动态 require)。
            let stamp = taskStampOf()
            const tRoot = tasksRoot as string
            for (let bump = 0; bump < 60 && fs.existsSync(path.join(tRoot, `${slug as string}-${stamp}`)); bump++) {
              stamp = taskStampOf(Date.now() + (bump + 1) * 1000)
            }
            const taskDirName = `${slug as string}-${stamp}`
            const taskDir = path.join(tRoot, taskDirName)
            if (fs.existsSync(taskDir)) throw new Error(`task dir collision under ${tRoot} for slug ${slug as string}`)
            const created = taskCreatedOf()
            // 模板来源优先级(ADR-0031):调用方显式文本 > templateDir 里的真身 > 内建默认。
            // 以前不传就回退 tasksRoot 上一级找 directive_template.md,那里没这文件 → ENOENT。
            const bodyRec = body as Record<string, unknown>
            let directiveTemplate = typeof bodyRec.directiveTemplate === 'string' ? bodyRec.directiveTemplate : null
            let toTemplate = typeof bodyRec.toTemplate === 'string' ? bodyRec.toTemplate : null
            const templateDir = typeof bodyRec.templateDir === 'string' && bodyRec.templateDir !== ''
              ? bodyRec.templateDir
              : null
            if ((!directiveTemplate || !toTemplate) && templateDir !== null) {
              assertTaskAscii(templateDir, 'templateDir')
              directiveTemplate = directiveTemplate ?? fs.readFileSync(path.join(templateDir, 'directive_template.md'), 'utf-8')
              toTemplate = toTemplate ?? fs.readFileSync(path.join(templateDir, 'to_template.md'), 'utf-8')
            }
            directiveTemplate = directiveTemplate ?? DEFAULT_DIRECTIVE_TEMPLATE
            toTemplate = toTemplate ?? DEFAULT_TO_TEMPLATE
            const baseline = typeof baselines === 'string' ? baselines
              : (baselines !== null && typeof baselines === 'object' && typeof (baselines as Record<string, unknown>).catalog === 'string'
                ? (baselines as Record<string, unknown>).catalog as string : '未登记')
            const out = buildMaterials({
              slug: slug as string, stamp, involved: (involved as unknown[]).map(String),
              title: typeof title === 'string' && title !== '' ? title : (slug as string),
              baseline, created,
              directiveTemplate: directiveTemplate as string, toTemplate: toTemplate as string,
            })
            // 占位残留断言:模板没填完就报错,不写半成品目录。
            const leftover = [...leftoverPlaceholders(out.directive), ...out.toFiles.flatMap((f) => leftoverPlaceholders(f.text))]
            if (leftover.length > 0) throw new Error(`template placeholders unfilled: ${[...new Set(leftover)].slice(0, 5).join(', ')}`)
            fs.mkdirSync(taskDir, { recursive: true })
            fs.writeFileSync(path.join(taskDir, 'directive.md'), out.directive, 'utf-8')
            for (const f of out.toFiles) fs.writeFileSync(path.join(taskDir, f.fileName), f.text, 'utf-8')
            // 空发起会话落盘屏障(ADR-0036):宿主只在 flush/append 时才把会话物化到盘上,
            // 建任务这种"停在空会话里干正事"的流程必须显式 flush 一次,否则会话在内存里,
            // 刷新页面后从列表消失(宿主 sessionQuery 只读持久化)。flush 失败不挡建任务,
            // 只回传给面板提示(用户刷新会丢会话,这是该知道的事)。
            let persistOk: boolean | null = null
            let persistError: string | null = null
            try {
              const persistence = ctx.get('sessionPersistence') as { flush?: () => Promise<void> } | undefined
              if (persistence && typeof persistence.flush === 'function') {
                await persistence.flush()
                persistOk = true
              } else {
                persistOk = false
                persistError = 'sessionPersistence unavailable(宿主未挂载持久化服务)'
              }
            } catch (e) {
              persistOk = false
              persistError = e instanceof Error ? e.message : String(e)
            }
            return writeJson(res, { ok: true, taskDir, taskDirName: out.taskDirName, files: ['directive.md', ...out.toFiles.map((f) => f.fileName)], persistOk, ...(persistError !== null ? { persistError } : {}) })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/launch',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const { taskDir, parentRoot } = body as Record<string, unknown>
            const involved = (body as Record<string, unknown>).involved
            if (typeof taskDir !== 'string' || taskDir === '') throw new Error('taskDir required')
            if (!Array.isArray(involved) || involved.length === 0) throw new Error('involved required')
            if (typeof parentRoot !== 'string' || parentRoot === '') throw new Error('parentRoot required')
            assertTaskAscii(taskDir, 'taskDir')
            assertTaskAscii(parentRoot, 'parentRoot')
            for (const repo of involved as unknown[]) assertTaskAscii(String(repo), 'involved[]')
            // issued 后才调:directive 状态非 issued 直接拒收,不拉空模板会话。
            // 显式传 skipIssuedCheck:true 可绕过(测试/探针用)。
            if (!(body as Record<string, unknown>).skipIssuedCheck) {
              // fs 走顶部静态导入。
              let directiveText = ''
              try {
                directiveText = fs.readFileSync(path.join(taskDir, 'directive.md'), 'utf-8')
              } catch {
                throw new Error('directive.md not found under taskDir (build first?)')
              }
              if (!/^status:\s*issued\b/m.test(directiveText)) {
                throw new Error('directive not issued (fill it and flip status: draft → issued first)')
              }
            }
            const agents = ctx.get('agents') as { create(o: unknown): Promise<{ agent?: { followup?: (m: unknown) => void } }> } | undefined
            if (!agents) throw new Error('agents unavailable')
            const bodyRec = body as Record<string, unknown>
            const provider = typeof bodyRec.provider === 'string' && bodyRec.provider !== '' ? bodyRec.provider : undefined
            const model = typeof bodyRec.model === 'string' && bodyRec.model !== '' ? bodyRec.model : undefined
            const taskRef = taskDir.replace(/\\/g, '/')
            const sessions: Array<Record<string, unknown>> = []
            for (const repo of (involved as unknown[]).map(String)) {
              const ctl = new AbortController()
              const key = `${taskDir}::${repo}::${Date.now()}`
              taskLaunchControllers.set(key, ctl)
              try {
                const cwd = path.join(parentRoot, ...repo.split('/'))
                const text = handoffText(taskRef, repo)
                if (ctl.signal.aborted) throw new Error('aborted')
                const out = await ensureGroupedSession(
                  { get: ctx.get.bind(ctx) as (name: string) => unknown, agents: agents as never },
                  { cwd, text, signal: ctl.signal, ...(provider ? { provider } : {}), ...(model ? { model } : {}) },
                )
                sessions.push({ repo, ok: true, ...out })
              } catch (e) {
                sessions.push({ repo, ok: false, error: e instanceof Error ? e.message : String(e) })
              } finally {
                taskLaunchControllers.delete(key)
              }
            }
            return writeJson(res, { ok: true, sessions, taskDir })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/report',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const { taskDir, from } = body as Record<string, unknown>
            if (typeof taskDir !== 'string' || taskDir === '') throw new Error('taskDir required')
            if (typeof from !== 'string' || from === '') throw new Error('from required')
            assertTaskAscii(taskDir, 'taskDir')
            assertTaskAscii(from, 'from')
            const bodyRec = body as Record<string, unknown>
            const fileName = reportFileName(from)
            const md = reportMarkdown({
              from,
              to: typeof bodyRec.to === 'string' ? bodyRec.to : undefined,
              slug: typeof bodyRec.slug === 'string' ? bodyRec.slug : '',
              ticket: typeof bodyRec.ticket === 'string' ? bodyRec.ticket : '',
              created: taskCreatedOf(),
              stuck: typeof bodyRec.stuck === 'string' ? bodyRec.stuck : '',
              change: typeof bodyRec.change === 'string' ? bodyRec.change : '',
              paths: Array.isArray(bodyRec.paths) ? (bodyRec.paths as unknown[]).map(String) : [],
            })
            const outPath = path.join(taskDir, fileName)
            fs.writeFileSync(outPath, md, 'utf-8')
            return writeJson(res, { ok: true, path: outPath })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/collect',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const { taskDir } = body as Record<string, unknown>
            if (typeof taskDir !== 'string' || taskDir === '') throw new Error('taskDir required')
            assertTaskAscii(taskDir, 'taskDir')
            const names = fs.readdirSync(taskDir).filter((n) => n.startsWith('back-') && n.endsWith('.md')).sort()
            const backs = names.map((n) => ({ file: n, text: fs.readFileSync(path.join(taskDir, n), 'utf-8') }))
            return writeJson(res, { ok: true, backs })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
      {
        kind: 'exact',
        path: '/dsh-session-enhance/api/task/stop',
        handler: async (req, res) => {
          try {
            const body = await readJsonBody(req)
            const ids = (body as Record<string, unknown>).ids
            let stopped = 0
            if (Array.isArray(ids) && ids.length > 0) {
              for (const id of ids.map(String)) {
                const ctl = taskLaunchControllers.get(id)
                if (ctl) { try { ctl.abort() } catch { /* 忽略 */ } taskLaunchControllers.delete(id); stopped++ }
              }
            } else {
              for (const ctl of taskLaunchControllers.values()) {
                try { ctl.abort() } catch { /* 忽略 */ } stopped++
              }
              taskLaunchControllers.clear()
            }
            clearTaskTempHandles()
            return writeJson(res, { ok: true, stopped })
          } catch (e) {
            return writeJson(res, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        },
      },
    ]
    // 真实 webServer.register 只接受单个 route(数组会被静默塞进前缀表导致路由失效,见 explorer 经验)。
    // WebServer 是共享服务,不随插件 fiber 销毁:disposer 必须绑定在 ctx.effect 上。
    // 否则关闭插件(HMR enabled=false)后路由残留,再次启用第一条即撞
    // `webserver: duplicate exact route "/dsh-session-enhance/api/start"`(ADR-0048)。
    // 参照 @doubleelec/dsh-file-pop 的写法:中途失败也回滚已注册的路由,不留半套。
    ctx.effect(() => {
      const disposers: Array<() => void> = []
      try {
        for (const route of routes) disposers.push(ctx.webServer.register(route))
      } catch (error) {
        for (const dispose of disposers) dispose()
        throw error
      }
      return () => {
        for (const dispose of disposers) dispose()
      }
    })

    // 唯一阻塞式 hold 工具(ADR-0027 前台占位,S28 修订例外):模型在占位 turn 内调它
    // 即挂起 = 运行态(蓝字 + 停止按钮);execute 内 await 辩论 settlement,不做论证。
    // 注册形态(宿主唯一 seam:tools 服务 register + defineTool 全 DSL):
    // parameters 用 DSL 写法({ sessionId: { type:'string', required:true, description } }),
    // 不能套 JSON Schema 的 { type:'object', properties } 壳(编译器按 DSL 编译,壳被拒);
    // output.render 必需(缺了 register 抛 TypeError);tools 已进 inject(顶部)。
    //
    // 注册结果必须可观测:旧写法(可选链 + 外层 catch)会在"tools 服务没注入"时
    // 静默不注册(catch 都不触发),占位链整体失效却查不出原因
    // (2026-10-30 实测踩到:profile 装的是旧副本,同时注册失败无人知)。
    // 现在:缺服务显式记原因、抛错记原因,/api/version 暴露 holdTool 状态。
    try {
      if (!ctx.tools) {
        holdToolError = 'tools service unavailable (inject missing or not applied)'
      } else {
        ctx.tools.register(defineTool({
          name: HOLD_TOOL_NAME,
          description: '前台占位:辩论在后台跑,本 turn 循环等每轮小结与终局。每次返回一轮小结就发到会话区再调 hold 等下一轮(waitRound 填已见轮次);终局文案照收尾。不做论证;用户点停即双停。',
          parameters: {
            sessionId: { type: 'string', required: true, description: '面板建单返回的 id' },
            waitRound: { type: 'integer', description: '已见轮次:首次 -1,开题小结后 0,第 N 轮小结后 N(缺省 -1)' },
          },
          output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: String(value) }],
          },
          execute: async (args, exec) => executeHoldTool(args, exec),
        }))
        holdToolRegistered = true
        holdToolError = null
      }
    } catch (e) {
      // 挂不上仍不拦路由注册(降级为 mirror+面板),但原因必须留在可读处。
      holdToolRegistered = false
      holdToolError = e instanceof Error ? e.message : String(e)
    }

    // 装载上一进程留下的局(ADR-0019)。后台做,不挡路由注册:
    // 面板在装载完成前轮询旧 id 会拿到一次 unknown-id,那是可接受的过渡态。
    void loadPersisted(ctx)
    // HMR 重载插件时(profile 的模块监听是可选项)必须关掉 KV 单元:
    // 同一个单元名未关就再开是调用方 bug,后端会直接 reject,那会让重载后的插件彻底没有持久化。
    // 用 ctx.effect 而不是 ctx.on('dispose'):cordis 4 的清理钩子是 effect 返回的 disposer。
    ctx.effect(() => () => {
      const unit = store
      store = null
      storeTried = false
      if (unit !== null) void unit.close().catch(() => { /* 关闭失败无补救,进程反正要走了 */ })
    })

    // 模型工具:唯一 hold 工具(ADR-0027 前台占位,S28 修订例外)。论证仍不走模型工具(host 直驱 subagents)。
  },
}
