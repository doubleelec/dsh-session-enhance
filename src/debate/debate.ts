/**
 * dsh-session-enhance — 辩论纯协议层(与载体无关,可单元测试)。
 *
 * 术语以 GLOSSARY.md 为准:开放性论证题(open_question)、建构者(builder)、
 * 挑战者(challenger)、制图员(synthesizer)、视角(lens)、成果地图(map)五件套、
 * 断言状态(claim_status 四态)、覆盖饱和(saturation)。
 */
import type { LensTemplate, QuestionType } from './lenses'
import { defaultLensIds } from './lenses'
import { DEFAULT_METHODOLOGY_ID, resolveMethodology, type MethodologyId, type MethodologySpec } from './methodology'

/** 断言类型:事实 / 推理 / 价值判断(ADR-0005)。 */
export type ClaimKind = 'fact' | 'reasoning' | 'value'

/** 断言状态四态:已支撑 / 推断 / 缺失 / 矛盾 —— 没有第五态(ADR-0001/0005)。 */
export type ClaimStatus = 'supported' | 'inferred' | 'missing' | 'contradicted'

/** 结构化轮次产物 schema 版本(ADR-0040,S28):control 真源;Markdown 仅渲染投影。 */
export const ROUND_SCHEMA_VERSION = 1

export type PendingPriority = 'high' | 'medium' | 'low'

export interface RoundPendingItem {
  id: string
  text: string
  priority: PendingPriority
  /** 可判定关闭条件(机器/人工可检查);缺失时由解析器补默认。 */
  close_condition: string
}

export interface RoundClaim {
  id: string
  text: string
  kind: ClaimKind
  status: ClaimStatus
  /** 引用的证据 id。 */
  evidence_ids?: string[]
}

export interface RoundEvidence {
  id: string
  claim_id?: string
  source?: string
  date_or_window?: string
  metric_or_scope?: string
  status: 'verified' | 'unverifiable' | 'missing'
  note?: string
}

export interface RoundConcession {
  claim_id?: string
  pending_id?: string
  text: string
}

export interface RoundControl {
  schema_version: number
  role: 'builder' | 'challenger' | 'synthesizer'
  round: number
  main_question: string
  criterion: string
  value_judgment: string
  answer: string
  agree: boolean
  pending: RoundPendingItem[]
  claims: RoundClaim[]
  evidence: RoundEvidence[]
  concessions: RoundConcession[]
  /** 机器可读新增说明;hasNewInfo 仍由宿主判定并落盘。 */
  changes?: string[]
  confidence_basis?: string
}

export interface RoundParseMeta {
  source: 'structured' | 'legacy'
  repair_attempted: boolean
  repair_succeeded: boolean
  errors: string[]
}

export interface RoundControlParse {
  control: RoundControl
  meta: RoundParseMeta
}

function asString(v: unknown): string { return typeof v === 'string' ? v.trim() : '' }
function asBool(v: unknown): boolean | null { return typeof v === 'boolean' ? v : null }
function asStrArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean) : []
}
function normalizePriority(v: unknown): PendingPriority {
  return v === 'high' || v === 'low' ? v : 'medium'
}

function normalizePendingItems(items: unknown, fallback: string[] | null): RoundPendingItem[] {
  const src = Array.isArray(items) ? items : null
  if (src) {
    const out: RoundPendingItem[] = []
    for (let i = 0; i < src.length; i++) {
      const it = src[i] as any
      if (typeof it === 'string') {
        const text = clipWord(it.trim(), PENDING_ITEM_MAX_LEN)
        if (!text) continue
        out.push({ id: `p${i + 1}`, text, priority: 'medium', close_condition: `明确给出“${text}”的可核验证据或明确判定不适用` })
        continue
      }
      if (!it || typeof it !== 'object') continue
      const text = clipWord(asString(it.text), PENDING_ITEM_MAX_LEN)
      if (!text) continue
      out.push({
        id: asString(it.id) || `p${i + 1}`,
        text,
        priority: normalizePriority(it.priority),
        close_condition: asString(it.close_condition) || `明确给出“${text}”的可核验证据或明确判定不适用`,
      })
      if (out.length >= PENDING_MAX_ITEMS) break
    }
    return out.slice(0, PENDING_MAX_ITEMS)
  }
  return (fallback ?? []).slice(0, PENDING_MAX_ITEMS).map((text, i) => ({
    id: `p${i + 1}`,
    text: clipWord(text, PENDING_ITEM_MAX_LEN),
    priority: 'medium' as const,
    close_condition: `明确给出“${text}”的可核验证据或明确判定不适用`,
  }))
}

function normalizeClaims(v: unknown): RoundClaim[] {
  if (!Array.isArray(v)) return []
  const out: RoundClaim[] = []
  for (let i = 0; i < v.length; i++) {
    const it = v[i] as any
    if (!it || typeof it !== 'object') continue
    const text = asString(it.text)
    if (!text) continue
    const kind: ClaimKind = it.kind === 'reasoning' || it.kind === 'value' ? it.kind : 'fact'
    const status: ClaimStatus = it.status === 'supported' || it.status === 'inferred' || it.status === 'contradicted' ? it.status : 'missing'
    out.push({ id: asString(it.id) || `c${i + 1}`, text, kind, status, evidence_ids: asStrArray(it.evidence_ids) })
  }
  return out
}

function normalizeEvidence(v: unknown): RoundEvidence[] {
  if (!Array.isArray(v)) return []
  const out: RoundEvidence[] = []
  for (let i = 0; i < v.length; i++) {
    const it = v[i] as any
    if (!it || typeof it !== 'object') continue
    const status = it.status === 'verified' || it.status === 'unverifiable' ? it.status : 'missing'
    out.push({
      id: asString(it.id) || `e${i + 1}`,
      claim_id: asString(it.claim_id) || undefined,
      source: asString(it.source) || undefined,
      date_or_window: asString(it.date_or_window) || undefined,
      metric_or_scope: asString(it.metric_or_scope) || undefined,
      status,
      note: asString(it.note) || undefined,
    })
  }
  return out
}

function normalizeConcessions(v: unknown): RoundConcession[] {
  if (!Array.isArray(v)) return []
  return v.map((it: any) => ({
    claim_id: asString(it?.claim_id) || undefined,
    pending_id: asString(it?.pending_id) || undefined,
    text: asString(it?.text),
  })).filter((x) => x.text !== '')
}

function extractControlJson(text: string): any | null {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i)
  const raw = fenced ? fenced[1] : null
  const candidate = raw ?? (() => {
    const m = text.match(/\{[\s\S]*"schema_version"[\s\S]*\}\s*$/)
    return m ? m[0] : null
  })()
  if (!candidate) return null
  try { return JSON.parse(candidate) } catch { return null }
}

function hasControlJsonAttempt(text: string): boolean {
  return /```json/i.test(text) || /"schema_version"\s*:/.test(text)
}

export function parseRoundControl(text: string, role: RoundControl['role'], round: number): RoundControlParse {
  const errors: string[] = []
  const obj = extractControlJson(text)
  const legacyPending = parsePendingItems(text)
  const legacy = {
    answer: parseAnswer(text),
    agree: parseAgree(text),
    pending: normalizePendingItems(null, legacyPending),
    framing: parseFraming(text),
  }
  if (obj && typeof obj === 'object') {
    const answer = asString(obj.answer)
    const agree = asBool(obj.agree)
    const main_question = asString(obj.main_question)
    const criterion = asString(obj.criterion)
    const value_judgment = asString(obj.value_judgment)
    if (!answer) errors.push('missing answer')
    if (agree === null) errors.push('missing agree')
    if (!main_question) errors.push('missing main_question')
    if (!criterion) errors.push('missing criterion')
    if (!value_judgment) errors.push('missing value_judgment')
    const control: RoundControl = {
      schema_version: Number(obj.schema_version) === ROUND_SCHEMA_VERSION ? ROUND_SCHEMA_VERSION : ROUND_SCHEMA_VERSION,
      role,
      round,
      main_question: main_question || legacy.framing.main_question || '(未提炼主问题)',
      criterion: criterion || legacy.framing.criterion || '(未给判据)',
      value_judgment: value_judgment || legacy.framing.value_judgment || '(未声明价值判断)',
      answer: answer || legacy.answer,
      agree: agree ?? legacy.agree,
      pending: normalizePendingItems(obj.pending, legacyPending),
      claims: normalizeClaims(obj.claims),
      evidence: normalizeEvidence(obj.evidence),
      concessions: normalizeConcessions(obj.concessions),
      changes: asStrArray(obj.changes),
      confidence_basis: asString(obj.confidence_basis) || undefined,
    }
    return { control, meta: { source: 'structured', repair_attempted: false, repair_succeeded: false, errors } }
  }
  // legacy fallback
  const control: RoundControl = {
    schema_version: ROUND_SCHEMA_VERSION,
    role,
    round,
    main_question: legacy.framing.main_question || '(未提炼主问题)',
    criterion: legacy.framing.criterion || '(未给判据)',
    value_judgment: legacy.framing.value_judgment || '(未声明价值判断)',
    answer: legacy.answer,
    agree: legacy.agree,
    pending: legacy.pending,
    claims: [],
    evidence: [],
    concessions: [],
    changes: sectionOf(text, '本轮变化') ? [sectionOf(text, '本轮变化')] : [],
  }
  if (hasControlJsonAttempt(text)) errors.push('invalid structured control json')
  else errors.push('no structured control json')
  return { control, meta: { source: 'legacy', repair_attempted: false, repair_succeeded: false, errors } }
}

function parseFraming(text: string): { main_question: string; criterion: string; value_judgment: string } {
  const sec = sectionOf(text, '结论摘要')
  const pick = (name: string): string => {
    const m = sec.match(new RegExp(`(?:^|\\n)\\s*${name}\\s*[:：]\\s*([^\\n]+)`))
    return m ? m[1].trim() : ''
  }
  return { main_question: pick('主问题'), criterion: pick('判据'), value_judgment: pick('价值判断') }
}

/** Whether control should trigger one repair retry (S28): malformed JSON attempt, or structured JSON missing required fields. Plain legacy markdown stays on the legacy path. */
export function needsControlRepair(parse: RoundControlParse): boolean {
  if (parse.meta.source === 'legacy') return hasControlJsonAttemptError(parse.meta.errors)
  return !isControlUsable(parse)
}

export function isControlUsable(parse: RoundControlParse): boolean {
  // Legacy markdown (no JSON attempt) remains usable for backward compat.
  if (parse.meta.source === 'legacy' && !hasControlJsonAttemptError(parse.meta.errors)) {
    return true
  }
  return parse.meta.errors.length === 0 && parse.control.answer !== '' && parse.control.main_question !== '(未提炼主问题)' && parse.control.criterion !== '(未给判据)'
}

export function hasControlJsonAttemptError(errors: string[]): boolean {
  return errors.includes('invalid structured control json')
}

export function buildControlRepairPrompt(original: string, errors: string[]): string {
  return [
    '你的上一条输出缺少可解析的结构化控制块。请只修格式/补字段，不改变立场与论证。',
    `缺失/问题: ${errors.join('; ') || 'unknown'}`,
    '请在回复末尾追加一个 ```json 代码块，内容为对象，字段：',
    '{"schema_version":1,"main_question":"...","criterion":"...","value_judgment":"...","answer":"...","agree":true|false,"pending":[{"id":"p1","text":"...","priority":"high|medium|low","close_condition":"..."}],"claims":[],"evidence":[],"concessions":[],"changes":["..."]}',
    '不要输出其它代码块。下面是原输出：',
    original,
  ].join('\n')
}

export function pendingTexts(control: RoundControl | null | undefined): string[] | null {
  if (!control) return null
  return control.pending.map((p) => p.text)
}

/** 第五态黑话:一旦出现视为无效输出,打回重出。 */
const BANNED_PHRASES = ['大概能', '基本满足', '总体可行', '原则上可以', '差不多', '应该没问题']

/** 检查文本是否含有第五态黑话。 */
export function containsBannedPhrase(text: string): string[] {
  return BANNED_PHRASES.filter((p) => text.includes(p))
}

/** 归一化答案:去空白/标点/大小写,用于共识收敛判定。标点表含 ASCII 全套(v3 补上半角逗号/句点等遗漏)。 */
export function normalizeAnswer(answer: string): string {
  return answer
    .replace(/\s+/g, '')
    .replace(/[。、，，．，！!？?；;：:「」『』（）()【】\[\]\"'“”‘’·…—–\-_\/\\|~@#￥$%^&*+=<>《》,.。、!?:;'"`~()\[\]{}]/g, '')
    .toLowerCase()
}

/** 共识收敛判定(双条件缺一不可):双方显式 agree 且归一化答案一致。 */
export function isConverged(aAgree: boolean, bAgree: boolean, aAnswer: string, bAnswer: string): boolean {
  if (!aAgree || !bAgree) return false
  if (aAnswer.trim() === '' || bAnswer.trim() === '') return false
  return normalizeAnswer(aAnswer) === normalizeAnswer(bAnswer)
}

/**
 * 停机信号解析协议版本(B5):prompt 里的自报格式一改就 +1,
 * 旧局靠 DebateRound.protoVersion 追溯当时用哪套解析。
 * v1: agree=/answer= 行 + 结论摘要回落;
 * v2: + 对方原文引用用【引R{轮}】…【/引】包裹(供引用审计,B6);
 * v3: + 归一化标点表补 ASCII 全套(半角逗号/句点曾漏判,共识召回补漏,只加不减);
 * v4: + `待决清单:` 行(焦点账本:挑战者列未决条件,逐轮只谈这些,清了才能收敛)
 *      + 新增判定只看「本轮变化」段(整篇找信号词会永远命中,饱和停机形同死代码)。
 * v5: + concession 段"已接受判据"收集(定义锁存:host 从接受轮收判据定义,带进下一轮 prompt)
 *      + 议题循环停机口径(清单在变但清不空、答案面不动,提前收尾)。
 * v6: + 制图 prompt 按题型给结论形状 + 结论/收敛状况拆行(`buildSynthesizerPrompt` 第三个参数)
 *      + answer= 定义收窄(普通读者一句话答原问题;只有选择题写"用户现在就要动手选什么")
 *      + 制图输入清洗(`renderTranscriptForSynthesizer`:去 host 协议行,只留论证)。
 * v7: + question 承接语消解(`isContinuationHint`:hint 只有指代没有实质问题时视为无 hint,
 *      回落找真正的用户问题;question 是对意图理解后的清晰描述,不是一句指代)
 *      + 已决事项账本(`settledItemsOf` + 焦点块第三段:中间结论已决不得重开)。
 * v8: + 结论摘要开头三行 framing(主问题/判据/价值判断),parseAnswer 回落时剔除这三行。
 * v9: + 收敛门放宽:noMaterialChange 降为观测信号,不再卡住真收敛;
 *      + 指代型辩题交给显式 AI 优化(混合式),不再靠正则穷举用户表达;
 *      + detectNewInfo 显式无新增声明与套话优先于信号词命中。
 */
export const STOP_PROTOCOL_VERSION = 9

/**
 * agree 自报解析:只认显式接受(大小写/全角/中文容忍)。
 * 注意:\\b 在 JS 里按 ASCII 词边界算,中文"是"不是词字符,`agree=是` 会被漏判——
 * 所以中文分支不用 \\b,改用行尾/非词字符前瞻。
 */
export function parseAgree(text: string): boolean {
  if (/(^|\n)\s*agree\s*[=:：]\s*(true|yes|是)\s*(?=$|[\s,;。)）])/i.test(text)) return true
  if (/(^|\n)\s*(接受|同意|认可)\s*(对方|该|这个)?\s*(答案|结论|方案)?\s*[=:：]\s*(true|yes|是)\s*(?=$|[\s,;。)）])/i.test(text)) return true
  return false
}

/** 答案自报解析:answer= 后同一行的文本(供归一化比对;缺失则回落结论摘要段)。 */
export function parseAnswer(text: string): string {
  const m = text.match(/(^|\n)\s*answer\s*[=:：]\s*([^\n]+)/i)
  if (m) return m[2].trim()
  const sec = text.match(/##\s*结论摘要\s*([\s\S]*?)(?=\n##\s*|$)/)
  if (!sec) return ''
  // framing 三行不是答案:answer= 缺失时回落也不能把「主问题:…」当成立场。
  const body = sec[1].split('\n').filter((l) => !/^\s*(主问题|判据|价值判断)\s*[:：]/.test(l)).join('\n').trim()
  return body.slice(0, 500)
}

/**
 * 题型→制图结论形状:制图员拿到题型才知道"回答原问题"长什么样。
 * selection=推荐方案(条件式也行);tradeoff=条件式(若 X 优先则 A);review=达标 verdict;
 * causal=机制链条。不匹配形状的结论(如选择题只谈过程)就是跑偏。
 */
export function answerShapeOf(questionType: QuestionType): string {
  switch (questionType) {
    case 'selection':
      return `结论形状(选择题):第一句必须写"推荐选 X"(条件式也行:"k≤3 选 A,超 3 选 B");不许以"本表只排…/k≤3…"这种过程限定开头——排什么不排什么是依据节的边界声明,不是结论。`
    case 'tradeoff':
      return `结论形状(权衡题):第一句必须是条件式("若 X 优先则选 A,若 Y 优先则选 B"),不许只谈过程不给条件。`
    case 'review':
      return `结论形状(评审题):第一句必须是达标 verdict("达标/基本达标/不达标") + 缺哪条,不许只谈过程。`
    case 'causal':
      return `结论形状(因果题):第一句必须是机制链条("因为 A 导致 B"),不许只谈"辩了几轮"。`
  }
}

/** answer= 行的题型定义:普通读者能读懂的一句话回答原问题;只有选择题才写"用户现在就要动手,建议选什么"。 */
export function answerSpecOf(questionType: QuestionType): string {
  const base = `answer=<普通读者能读懂的一句话,直接回答上面的原问题;不写过程黑话(如"只排隔离稳"),不写"见上文">`
  if (questionType === 'selection') {
    return `${base}(你是选择题:按"用户现在就要动手,建议选什么"写,可执行;条件式也行)`
  }
  return `${base}`
}

/**
 * 混合式指代消解(ADR-0044):正则只做守门 + 触发,AI 负责语义提炼。
 *
 * 旧版用正则穷举人类承接语("就以上问题继续""请再次就这个问题辩论吧"…),
 * 线上实测组合爆炸必然漏检:漏一句就把指令当辩题、整局跑偏(2026-12-28 实测)。
 * 现在正则只承担两件确定性工作:
 *   1. needsQuestionRefinement:低成本触发,宁可多触发也别漏;
 *   2. isHoldControlText:机器生成的 hold/占位控制语,绝不放进 AI 流程。
 * "这句话到底在指哪个问题"交给模型结合上下文改写,再由 validateRefinedQuestion 校验防漂移。
 */

/** 系统控制面文本(hold 占位/镜像流):确定性拦截,绝不送进 AI 提炼。 */
export function isHoldControlText(text: string): boolean {
  return /debate_hold_foreground|已后台启动|请循环执行|^开放辩论/.test(text.trim())
}

/** 指代/承接触发条件(只触发 AI 提炼,不裁决问题是否有效)。 */
export function needsQuestionRefinement(question: string): boolean {
  const t = question.trim()
  if (t === '') return false
  // 明确问号且不是"这个问题吗"式指代 → 多半已是自包含问题。
  if (/[?？]/.test(t) && !/这个|那个|上述|以上|前面|刚才|它|此/.test(t)) return false
  const deictic = /(这个|那个|这些|那些|上述|以上|前面|之前|刚才|刚刚|先前|该问题|此问题|它|它们)/
  const action = /(继续|接着|再|重新|深入|展开|细化|辩一轮|再来|重来|还是|照旧|按原|同上)/
  if (deictic.test(t) && action.test(t)) return true
  // 纯"继续/再辩一轮"式指令(无实体对象)。
  if (action.test(t) && Array.from(t.replace(/[\s，。、；;,.!！?？:：…—\-–]+/gu, '')).length <= 12) return true
  return false
}

/** 旧承接语判据保留为纯文本初筛(供背景包去噪与兼容单测),不再充当问题裁决。 */
export function isContinuationHint(hint: string): boolean {
  const t = hint.trim()
  if (t === '') return false
  return needsQuestionRefinement(t) && !/[?？]/.test(t)
}

/** 给 AI 提炼器的结构化 prompt(只输出一个自包含的具体问题,禁止理解成执行指令)。 */
export function buildQuestionRefinePrompt(input: {
  candidate: string
  context: string
  fallbackQuestion: string
}): string {
  return [
    '你是辩题提炼器。用户输入可能是一句指代(如"请再次就这个问题辩论吧"),',
    '你的唯一任务:结合会话历史,把它改写成一个自包含、可独立辩论的具体问题。',
    '',
    `用户输入: ${input.candidate}`,
    '',
    `会话历史(最近几条用户与助手消息):`,
    input.context === '' ? '(空)' : input.context,
    '',
    `历史中最近的具体问题(供核对指代对象,不要照抄与本轮无关的内容): ${input.fallbackQuestion || '(无)'}`,
    '',
    '铁律:',
    '1. 只输出一行具体问题,不要解释、不要加引号、不要加前缀、不要回答这个问题。',
    '2. 若用户输入本身已是自包含的具体问题,原样输出。',
    '3. 绝对不要输出任何工具调用指令、会话 id、hold 或"后台启动"等系统控制语。',
    '4. 若历史里找不到指代对象,输出一行:UNRESOLVED',
    '5. 不要输出 [Model: ...] 等模型自报行,不要输出 Markdown 标题或引号。',
  ].join('\n')
}

/** AI 提炼结果校验:剥掉模型自报/包装行,拒控制语、UNRESOLVED、仍是指代;不通过一律回落。 */
export function validateRefinedQuestion(raw: string, fallbackQuestion: string): string | null {
  if (typeof raw !== 'string') return null
  // 有些模型会先吐 [Model: ...] 或 MODEL:... 自报行,或套 Markdown 引号;剥掉后取第一行实质内容。
  const line = raw
    .split('\n')
    .map((l) => l.trim().replace(/^```.*$/, '').trim())
    .filter((l) => l !== '' && !/^\[?Model\s*:/i.test(l) && !/^MODEL\s*:/i.test(l))
    .map((l) => l.replace(/^["'「『`*_]+|["'」』`*_]+$/g, '').trim())
    .filter(Boolean)[0] ?? ''
  if (line === '' || line === 'UNRESOLVED' || isHoldControlText(line)) return null
  if (Array.from(line).length > 300 || Array.from(line).length < 4) return null
  // 提炼结果不应仍是同一句指代。
  if (needsQuestionRefinement(line)) return null
  return fallbackQuestion !== '' && line === fallbackQuestion ? fallbackQuestion : line
}
/** 未决清单单项上限(超长截断,防单条吃掉整个 prompt 预算)。 */
export const PENDING_ITEM_MAX_LEN = 60

/** 截断不断词:超长时回退到上限内最后一个空白/标点处,免得把词从中间劈开。 */
function clipWord(s: string, max: number): string {
  if (s.length <= max) return s
  const head = s.slice(0, max)
  // 中英文的词边界:空白 + 常见分隔标点(逗号/句号/分号/顿号/括号/冒号等)。
  const m = head.match(/^(.*)[\s，。、；;,.!?！？:：()（）「」『』【】\[\]]/)
  const cut = m ? m[1].trimEnd() : ''
  // 有边界就认(哪怕只剩几个字,也是完整词);无边界才硬切。
  return cut !== '' ? cut : head
}
/** 未决清单条数上限(超出丢弃:账本要短才好读,长清单本身就是失焦信号)。 */
export const PENDING_MAX_ITEMS = 6

/** 未决清单行的 prompt 规格(改措辞必须同步 parsePendingItems 的正则)。 */
export const PENDING_LINE_SPEC =
  '待决清单=<你仍要求对方补齐的条件,用分号分隔、每条一句话;已全部解决就写 无>'

/**
 * 未决清单解析(焦点账本,B7):挑战者本轮仍要求对方补齐的条件,逐条带进下一轮。
 *
 * 实测动机(2026-10 跑局):挑战者每轮都在说"接受①②但须补三处",10 轮里有 8 轮在
 * 逐条吸收上一轮新提的条件——因为没有账本,条件只能靠正文重述,既啰嗦又反复。
 * 只认固定行 `待决清单: A;B;C`(分号/竖线/顿号分隔);`无`/`0`/空 表示已清空。
 * 返回 null 表示**本轮没提供清单**(回落旧行为),与 [] (明确清零) 区分开。
 */
export function parsePendingItems(text: string): string[] | null {
  const m = text.match(/(^|\n)\s*待决清单\s*[=:：]\s*([^\n]*)/)
  if (!m) return null
  const raw = m[2].trim()
  if (raw === '' || /^(无|none|0|没有|已清空|空|null)$/i.test(raw)) return []
  const items = raw
    .split(/[；;|]/)
    .flatMap((s) => s.split('、'))
    .map((s) => s.replace(/^\s*[-*\d]+\s*[)）.、:：]?\s*/, '').trim())
    .filter((s) => s !== '' && !/^(无|none)$/i.test(s))
    .map((s) => clipWord(s, PENDING_ITEM_MAX_LEN))
  return items.slice(0, PENDING_MAX_ITEMS)
}

/** 已决事项收集的纯函数缝:host 侧 settledItemsOf 的同源判据,单测与实现共用。 */
export function isSettledDefLine(t: string): boolean {
  return /(定义|口径|尺子|尺度|判据|判定线)/.test(t)
}

/**
 * 已决事项收集(S15 中间结论账本):concession 段里"接受…"但**不是**判据定义的行。
 * 三本账分工:未决清单=还要补什么;已接受判据=锁了什么尺子;已决事项=定了什么结论。
 * 线上实测:R16"轮=2h 人在场"、R18 两合取,两边都不收,下一轮 invisible,R19 换个角度重开。
 * 定义行归 settledDefsOf,不进这里(两本账不重账,同源判据见 isSettledDefLine)。
 */
export function settledItemsOf(transcript: Array<{ role: string; text: string }>): string[] {
  const items: string[] = []
  const seen = new Set<string>()
  for (const e of transcript) {
    if (e.role !== 'challenger' && e.role !== 'builder') continue
    const m = e.text.match(/concession([\s\S]*?)(?=\n##\s|\nMODEL:|$)/i)
    if (!m) continue
    for (const line of m[1].split('\n')) {
      const t = line.trim().replace(/^[-*\d]+\s*[)）.、:：]?\s*/, '')
      if (!/接受/.test(t) || isSettledDefLine(t)) continue
      const key = t.slice(0, 40)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      items.push(t.length > 80 ? `${t.slice(0, 80)}…` : t)
      if (items.length >= SETTLED_ITEMS_MAX) return items
    }
  }
  return items
}

/** 已决事项条数上限:与判据账本同口径(账本要短,先接受的先记)。 */
export const SETTLED_ITEMS_MAX = 3

/**
 * concession 行清洗:去列表符,取正文。
 */
function cleanConcessionLine(line: string): string {
  return line.trim().replace(/^[-*\d]+\s*[)）.、:：]?\s*/, '')
}

/** 未决清单归一化(比停滞用):去空白标点,排序,便于逐条比对)。 */
export function normalizePending(items: string[]): string[] {
  return items.map((s) => normalizeAnswer(s)).filter((s) => s !== '').sort()
}

/**
 * 焦点停滞判定(B7):连续 window 轮未决清单**逐条相同**且都不为空 → 谈不动了,停机。
 * 比原来的信号词口径精确得多:清单是模型自己列的编号条目,不是满篇找"缺口"两个字。
 */
export function pendingStalled(rounds: DebateRound[], window = 2): boolean {
  if (rounds.length < window) return false
  const tail = rounds.slice(-window)
  const keys = tail.map((r) => normalizePending(r.pendingItems ?? []).join('|'))
  if (keys.some((k) => k === '')) return false
  return keys.every((k) => k === keys[0])
}

/**
 * 未决清单注入块:下一轮只谈这些,已结项不得重开。
 *
 * 定义锁存(线上 20 轮局的教训):已接受的判据定义(如"横连贯=结构尺")
 * 必须原样带进下一轮 prompt——挑战者只能挑战"尺子本身错了"(给反例),
 * 不能悄悄换一把尺子重算(同一格子四轮换三种含义,挑战永不枯竭)。
 * 已决事项(S15):concession 里接受的非定义行(如"轮=2h 人在场")同样带进 prompt,
 * 已决不得重开,除非给反例——中间结论不再 invisible。
 * 锁存的定义与已决都由 host 从"接受"轮里收,纯函数只管拼装。
 * 空清单时只剩锁存/已决块(不清零:收尾轮清单空了,判据和结论还在,照样锁)。
 */
export function formatPendingFocus(items: string[], settledDefs: string[] = [], settledItems: string[] = []): string {
  const defs = settledDefs.map((s) => s.trim()).filter((s) => s !== '')
  const settled = settledItems.map((s) => s.trim()).filter((s) => s !== '')
  if (items.length === 0 && defs.length === 0 && settled.length === 0) return ''
  const lines: string[] = []
  if (items.length > 0) {
    const list = items.map((s, i) => `${i + 1}. ${s}`).join('\n')
    lines.push(
      `待决清单(本轮焦点,共 ${items.length} 条):`,
      list,
      `本轮规则:只处理清单内条目,逐条给「接受/守住/部分接受」+ 依据;`,
      `不得重开清单外已结事项;确实发现致命新问题最多新增 1 条,并在清单里写明。`,
    )
  }
  if (defs.length > 0) {
    lines.push(
      `已接受判据(锁存,不得换尺重算):`,
      ...defs.map((d, i) => `  ${i + 1}. ${d}`),
      `违反即无效:只能挑战"判据本身错了"(给反例+替代判据),不能用另一把尺子悄悄重算同一格。`,
    )
  }
  if (settled.length > 0) {
    lines.push(
      `已决事项(不得重开,除非给反例):`,
      ...settled.map((d, i) => `  ${i + 1}. ${d}`),
      `违反即无效:已决结论只能用反例推翻,不能换个角度悄悄重开同一条。`,
    )
  }
  if (items.length > 0) {
    lines.push(`结束时同步更新清单:已解决的不再列入,仍未解决的照抄原文(便于 host 比对是否停滞)。`)
  }
  return lines.join('\n')
}

/** 已接受判据条数上限:账本要短,超了只留前 N 条(先接受的先锁,后接受的等下一轮)。 */
export const SETTLED_DEFS_MAX = 3

/**
 * 议题循环判定(线上 20 轮局的教训):清单一直在变(pendingStalled 不触发,逐条比对不同)、
 * 每轮也有真新增(hasNewInfo 全 true,由调用方 isSaturated 保证先查),但连续 4 轮清单
 * 始终清不空(长度 ≥1),且双方答案归一化后始终各自不变——议题面在缩小,结论面一动不动,
 * 再谈只是在同一格里换尺子,不值得烧到上限轮。
 * 纯字面判据,不做语义判断:"同主题"是不可靠的启发式(同一格子的四种说法
 * 首词全不一样),但"清单在变 + 清单不空 + 答案各自不动 + 轮数够多"是可观测的绕圈形状。
 */
export function isTopicLoop(rounds: DebateRound[], window = 4): boolean {
  if (rounds.length < window) return false
  const tail = rounds.slice(-window)
  // 清单始终非空(有账本且没谈完) + 清单在变(静止清单是停滞,不是循环,归 pendingStalled 管)。
  const lists = tail.map((r) => normalizePending(r.pendingItems ?? []).join('|'))
  if (lists.some((k) => k === '')) return false
  if (lists.every((k) => k === lists[0])) return false
  // 答案双方各自归一化后始终不变(结论面不动)。分开比对:拼接比对里 `|` 会被归一化抹掉,
  // 交换双方答案也能撞车,必须 b 比 b、c 比 c。
  const builderAns = tail.map((r) => normalizeAnswer(r.builderAnswer))
  const challengerAns = tail.map((r) => normalizeAnswer(r.challengerAnswer))
  if (builderAns.some((a) => a === '') || challengerAns.some((a) => a === '')) return false
  return builderAns.every((a) => a === builderAns[0]) && challengerAns.every((a) => a === challengerAns[0])
}

/**
 * 新增信息信号词。命中即算"本轮有新增"——但必须过否定关(见 hasNewInfoSignal)。
 */
const NEW_INFO_RE = /(缺口|缺失|新增|新发现|让步|收回|新视角|补充)/g

/** 否定词:出现在信号词前的窗口内,则该次命中不算新增(B1:"没有新增缺口"曾被读成有新增)。 */
const NEGATION_RE = /(没有|没有任何|无任何|不存在|未见|未发现|不再|尚未|未|无)/

/**
 * 文本里是否存在**未被否定**的新增信息信号。
 * 逐次命中信号词,回看前 8 个字符;窗内有否定词则视为该次命中被否定。
 * 例:"没有新增缺口" → 两次命中(新增/缺口)窗内都有"没有" → false;
 *     "新增缺口:缺压测数据" → 窗内无否定 → true。
 */
export function hasNewInfoSignal(text: string): boolean {
  NEW_INFO_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = NEW_INFO_RE.exec(text)) !== null) {
    const from = Math.max(0, m.index - 8)
    const window = text.slice(from, m.index)
    // 否定只在自己所在的那一行内生效,避免上一行的否定污染下一行。
    const lineStart = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('。'))
    const local = lineStart >= 0 ? window.slice(lineStart + 1) : window
    if (!NEGATION_RE.test(local)) return true
  }
  return false
}

/** 显式"无新增"声明:模型明说没有新东西时,别再靠相似度硬算成有新增(B1 补强)。 */
const DECLARED_NO_CHANGE_RE =
  /((没有|无|未|不再|尚未)\s*(任何)?\s*(新增|新)\s*(的)?\s*(缺口|视角|变化|信息|观点|让步|补充|挑战|发现))|((没有|无|未)\s*(让步|收回|补充))/

/** 高频套话:即使句子里有"缺口/补充"字样,本身不携带任何具体新增信息。 */
const BOILERPLATE_CHANGE_RE =
  /^(?:无|没有|无新增|没有新增|无新增缺口|没有新增缺口|无新增观点|没有新增观点|无新增挑战|无新增让步|无新视角|没有新视角|暂无|无变化|立场不变|无实质变化|维持原判|同上|不变)[。.!！,，、;；:：\s]*$/u

/** 中文语义词片段(2~4 字窗口):用于无模型成本地比对两轮变化段是否只是换措辞。 */
function changeShingles(text: string, size = 2): Set<string> {
  const norm = normalizeAnswer(text)
  const out = new Set<string>()
  for (let i = 0; i <= norm.length - size; i++) out.add(norm.slice(i, i + size))
  return out
}

/** 相似度(Jaccard):两轮变化段高度重合即视为复述,不值得再开一轮。 */
export function changeSimilarity(prev: string, curr: string): number {
  const a = changeShingles(prev)
  const b = changeShingles(curr)
  if (a.size === 0 && b.size === 0) return 1
  let hit = 0
  for (const x of a) if (b.has(x)) hit++
  return hit / (a.size + b.size - hit)
}

/** 饱和启发式(host 侧零模型成本):本轮相对上一轮是否有新增信息。 */
export function detectNewInfo(prev: string, curr: string): boolean {
  const norm = (t: string): string => normalizeAnswer(t).slice(0, 4000)
  const a = norm(prev)
  const b = norm(curr)
  if (a === '' || b === '') return true
  if (a === b) return false
  const currClean = curr.trim()
  if (BOILERPLATE_CHANGE_RE.test(currClean)) return false
  // 显式声明"本轮没有新增/没有让步"→ 直接认定无新增;即使句中同时出现"新增缺口"这类词,
  // 模型是在说"没有",不该因为信号词命中而误判成有新增(旧口径否定关放在 positive 之后,形同虚设)。
  if (DECLARED_NO_CHANGE_RE.test(currClean)) return false
  const positive = hasNewInfoSignal(curr)
  // 非否定的新增信号即算有新增(否定关见 hasNewInfoSignal)。
  if (positive) return true
  // 文本相似度兜底:归一化后一方包含另一方且长度差 < 10% 视为车轱辘话。
  const longer = a.length >= b.length ? a : b
  const shorter = a.length >= b.length ? b : a
  if (longer.includes(shorter) && (longer.length - shorter.length) / longer.length < 0.1) return false
  return true
}

/** 交棒载荷瘦身结果。 */
export interface HandoffBrief {
  /** 投给下一棒的文本(结论摘要 + 本轮变化 + 截断后的详细论证 + 对方自报行)。 */
  text: string
  /** 原文字数。 */
  fullChars: number
  /** 瘦身后字数。 */
  briefChars: number
  /** 详细论证是否被截断。 */
  truncated: boolean
}

/**
 * 取「本轮变化」段(v4 新增判定只看这一段)。
 * 整篇找信号词的问题:挑战者单轮 6000~8000 字,几乎必然出现"缺口/补充"这类词,
 * 于是 hasNewInfo 永远为真、饱和停机形同死代码(2026-10 实测:10 轮全 true,只能跑满)。
 */
export function changesOf(text: string): string {
  return sectionOf(text, '本轮变化')
}

/** 取三段之一(导出:host 做对话区镜像摘要时只取「结论摘要」)。 */
export function sectionText(text: string, name: string): string {
  return sectionOf(text, name)
}

/**
 * 输出结构门(H3):一方输出必须带齐三段(结论摘要/详细论证/本轮变化)。
 * 旧局教训(se-mvtbip75-1 R2 builder 15 字脏输出,无三段、无 agree/answer):
 * 这种输出不能进交棒/停机判定——解析出的空 answer 会污染收敛比对,
 * 缺失的「本轮变化」段会让 hasNewInfo 回落整篇比对(永远 true)。
 * 缺哪段就报哪段,host 侧如实 mirror,面板可观测。
 */
export function missingSections(text: string): string[] {
  const missing: string[] = []
  for (const name of ['结论摘要', '详细论证', '本轮变化'] as const) {
    if (sectionOf(text, name) === '') missing.push(name)
  }
  return missing
}

/** 取三段中的一段(标题行原样,内容到下一个 ## 为止)。 */
function sectionOf(text: string, name: string): string {
  const re = new RegExp(`##\\s*${name}\\s*([\\s\\S]*?)(?=\\n##\\s|$)`)
  const m = text.match(re)
  return m ? m[1].trim() : ''
}

/** 头尾截断:保头 60% 保尾 40%,中间插省略标记。 */
function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return { text: `${text.slice(0, head)}\n…(详细论证中段已略,全文见 transcript)\n${text.slice(-tail)}`, truncated: true }
}

/**
 * 交棒载荷瘦身(B4/S2):跨轮交棒只传结论摘要 + 本轮变化,详细论证按预算头尾截断,
 * 并把对方的 agree/answer 自报压成一行(host 已解析,正文里不再重复)。
 * 全文仍在 transcript,审计可回跳;同轮内(builder→challenger)仍传全文,保证能逐条引用原文。
 */
export function slimHandoff(text: string, maxChars = HANDOFF_MAX_CHARS): HandoffBrief {
  const fullChars = text.length
  const agree = parseAgree(text) ? 'true' : 'false'
  const answer = parseAnswer(text)
  const head = `[对方自报] agree=${agree}${answer !== '' ? ` answer=${answer}` : ''}`
  const summary = sectionOf(text, '结论摘要')
  const delta = sectionOf(text, '本轮变化')
  const detail = sectionOf(text, '详细论证')
  const fixed = [head, summary !== '' ? `## 结论摘要\n${summary}` : '', delta !== '' ? `## 本轮变化\n${delta}` : '']
    .filter((s) => s !== '')
    .join('\n\n')
  const budget = Math.max(0, maxChars - fixed.length - 40)
  const clipped = clip(detail, budget)
  const parts = [fixed]
  if (detail !== '') parts.push(`## 详细论证${clipped.truncated ? '(已截断)' : ''}\n${clipped.text}`)
  const out = parts.join('\n\n')
  return { text: out, fullChars, briefChars: out.length, truncated: clipped.truncated }
}

/** 一轮交锋结果(落进会话供审计:为什么停要有据可查,见 QAS-2)。 */
export interface DebateRound {
  round: number
  builderAnswer: string
  builderAgree: boolean
  challengerAnswer: string
  challengerAgree: boolean
  /** 本轮是否有新增信息(新视角 / 新缺口 / 状态变化任一)。 */
  hasNewInfo: boolean
  /** 本轮投给建构者的交棒载荷字数(上下文预算可观测,B4/S2)。 */
  builderRelayChars: number
  /** 构造本记录时用的停机信号解析协议版本(协议一改就 +1,B5/S3)。 */
  protoVersion: number
  /** 挑战者本轮自报的未决条件清单(B7 焦点账本;null=本轮没提供,[]=明确清零)。 */
  pendingItems: string[] | null
  /** 挑战者本轮引用建构者原文的命中统计(B6/S3,见 auditQuotes)。 */
  quoteAudit: QuoteAudit
  /** 任一方缺三段(旧局脏输出)时记缺段名;齐全记 null(只审计不 gate,见 missingSections)。 */
  malformedSides?: { builder: string[]; challenger: string[] } | null
  /**
   * 本轮双方输出里的文件型出处指针存在性审计(只审计不 gate,见 auditPointers)。
   * 可选:老记录没有它,读到即 unknown(不 bump RECORD_VERSION,见 ADR-0021);
   * null=本轮无文件型指针(跟 quoteAudit.hitRate=null 同一哲学)。
   */
  pointerAudit?: PointerAudit | null
  /** 结构化控制产物 schema 版本(ADR-0040,S28)。缺失=旧局。 */
  schemaVersion?: number
  /** 结构化控制产物(ADR-0040,S28)。缺失表示旧局/legacy 解析。 */
  builderControl?: RoundControl | null
  challengerControl?: RoundControl | null
  /** 解析/修复元信息(ADR-0040,S28)。 */
  parseMeta?: { builder: RoundParseMeta; challenger: RoundParseMeta } | null
  /** S30: 审计指标快照(可选,旧记录缺省)。 */
  metrics?: RoundMetrics | null
}

export interface RoundMetrics {
  citationHitRate: number | null
  pointerHitRate: number | null
  hallucinatedPointerRate: number | null
  missingSectionRate: number
  pendingCloseRate: number | null
  verifiableEvidenceRate: number | null
  blockedByAudit: boolean
  reasons: string[]
}

export interface AuditThresholds {
  minCitationHitRate: number
  maxHallucinatedPointerRate: number
  maxMissingSectionRate: number
}

export const DEFAULT_AUDIT_THRESHOLDS: AuditThresholds = {
  minCitationHitRate: 0.15,
  maxHallucinatedPointerRate: 0.34,
  maxMissingSectionRate: 0.34,
}

export function normalizeAuditThresholds(t?: Partial<AuditThresholds> | null): AuditThresholds {
  const d = DEFAULT_AUDIT_THRESHOLDS
  const n = (v: unknown, fb: number) => typeof v === 'number' && Number.isFinite(v) ? v : fb
  const minCitationHitRate = Math.max(0, Math.min(0.95, n(t?.minCitationHitRate, d.minCitationHitRate)))
  const maxHallucinatedPointerRate = Math.max(0, Math.min(1, n(t?.maxHallucinatedPointerRate, d.maxHallucinatedPointerRate)))
  const maxMissingSectionRate = Math.max(0.1, Math.min(1, n(t?.maxMissingSectionRate, d.maxMissingSectionRate))) // safe floor: never require perfect sections
  return { minCitationHitRate, maxHallucinatedPointerRate, maxMissingSectionRate }
}

export function computeRoundMetrics(round: DebateRound, prev: DebateRound | undefined, thresholds: AuditThresholds = DEFAULT_AUDIT_THRESHOLDS): RoundMetrics {
  const th = normalizeAuditThresholds(thresholds)
  const citationHitRate = round.quoteAudit.hitRate
  const pointerHitRate = round.pointerAudit?.hitRate ?? null
  const hallucinatedPointerRate = round.pointerAudit && round.pointerAudit.total > 0
    ? round.pointerAudit.missing.length / round.pointerAudit.total
    : null
  const missingCount = (round.malformedSides?.builder.length ?? 0) + (round.malformedSides?.challenger.length ?? 0)
  const missingSectionRate = missingCount / 6 // 2 sides * 3 sections
  const prevPending = prev?.pendingItems ?? null
  const currPending = round.pendingItems ?? null
  const pendingCloseRate = prevPending && prevPending.length > 0 && currPending !== null
    ? Math.max(0, Math.min(1, (prevPending.length - currPending.length) / prevPending.length))
    : null
  const evidence = [...(round.builderControl?.evidence ?? []), ...(round.challengerControl?.evidence ?? [])]
  const verifiableEvidenceRate = evidence.length > 0
    ? evidence.filter(e => e.status === 'verified' || e.status === 'unverifiable').length / evidence.length
    : null
  const reasons: string[] = []
  // S30: only block when there was meaningful quotable material; avoids penalizing tiny legacy outputs.
  if (citationHitRate !== null && round.quoteAudit.quotableLines >= 3 && citationHitRate < th.minCitationHitRate) reasons.push('citation_hit_low')
  if (hallucinatedPointerRate !== null && hallucinatedPointerRate > th.maxHallucinatedPointerRate) reasons.push('pointer_hallucination')
  // missing sections are audited/reported; default not a hard convergence blocker for legacy rounds.
  if (missingSectionRate > th.maxMissingSectionRate && round.schemaVersion === ROUND_SCHEMA_VERSION && (round.parseMeta?.builder.source === 'structured' || round.parseMeta?.challenger.source === 'structured')) {
    reasons.push('missing_sections')
  }
  return { citationHitRate, pointerHitRate, hallucinatedPointerRate, missingSectionRate, pendingCloseRate, verifiableEvidenceRate, blockedByAudit: reasons.length > 0, reasons }
}

/**
 * 引用审计(B6):挑战者"必须引用对方原文"的硬约束有没有被遵守,
 * 用 transcript 回放统计量化,不靠模型自报。
 */
export interface QuoteAudit {
  /** 建构者本轮输出里可被引用的候选句数(去空白后长度≥阈值的实质句)。 */
  quotableLines: number
  /** 挑战者本轮命中了其中多少句(片段命中即算,见 QUOTE_FRAG_LEN)。 */
  quotedLines: number
  /** 含命中片段的建构者行号(1-based),可回跳 transcript 原文核对。 */
  hitLines: number[]
  /** 命中率 = quotedLines / quotableLines(无可引用句时为 null,不算 0)。 */
  hitRate: number | null
}

/** 可被引用的实质句:去空白后长度阈值(太短的不算引用,避免"的/了"式误命中)。 */
export const QUOTABLE_MIN_LEN = 12

/** 引用命中的片段窗口:挑战者包含建构者原文中连续这么多字即算命中(B6/S3:片段级)。 */
export const QUOTE_FRAG_LEN = 12

/** B6 实测锚:瘦身后挑战者引用命中率的告警线,低于此值说明瘦身砍掉了关键证据。 */
export const QUOTE_HIT_ALERT = 0.3

/**
 * 引用审计:用挑战者本轮 text 里是否出现建构者本轮原文**片段**来统计命中。
 * 整行子串太严——钢人化复述本来就是改写,挑战者常只抄短语(如"无成本闸成立")
 * 而非整行,整行口径会把"逐条打了 Q1-Q6"记成 0 命中(实测 verify9 R2:0/22)。
 * - 候选句:建构者输出去掉段标题/`[对方自报]`/`MODEL:`/`agree=/answer=`/空行后,
 *   长行再按句号/感叹/问号/分号切分,每句去空白后长度≥阈值才算;
 * - 命中:候选句中存在连续 QUOTE_FRAG_LEN 字原样出现在挑战者文本(去空白后)里;
 * - hitLines 记含命中片段的建构者行号(1-based),可回跳 transcript 原文核对。
 * 返回 hitRate=null 表示本轮无可引用句(建构者输出太短),与"引用 0 行"区分开。
 * 仍是下限估计:纯改写(一个字都不抄)依然抓不到,见 ADR-0016。
 */
export function auditQuotes(builderOut: string, challengerOut: string): QuoteAudit {
  const chal = challengerOut.replace(/\s+/g, '')
  const cands: Array<{ lineNo: number; text: string }> = []
  builderOut.split('\n').forEach((raw, idx) => {
    const line = raw.trim()
    if (line === '') return
    if (/^#{2,}\s/.test(line)) return
    if (/^\[对方自报\]/.test(line)) return
    if (/^MODEL:/i.test(line)) return
    if (/^(agree|answer)\s*[=:：]/.test(line)) return
    // 长行按句切分:多句各算各的,转述式引用常只抄其中一句。
    for (const seg of line.split(/(?<=[。！？；;])/)) {
      const s = seg.trim().replace(/\s+/g, '')
      if (s.length < QUOTABLE_MIN_LEN) continue
      cands.push({ lineNo: idx + 1, text: s })
    }
  })
  const hitLineSet = new Set<number>()
  let quoted = 0
  for (const c of cands) {
    if (hasFragHit(c.text, chal)) {
      quoted++
      hitLineSet.add(c.lineNo)
    }
  }
  return {
    quotableLines: cands.length,
    quotedLines: quoted,
    hitLines: [...hitLineSet].sort((a, b) => a - b),
    hitRate: cands.length === 0 ? null : quoted / cands.length,
  }
}

/** 候选句中是否存在连续 QUOTE_FRAG_LEN 字原样出现在挑战者文本里。 */
function hasFragHit(sent: string, chalNorm: string): boolean {
  if (sent.length < QUOTE_FRAG_LEN) return chalNorm.includes(sent)
  for (let i = 0; i + QUOTE_FRAG_LEN <= sent.length; i++) {
    if (chalNorm.includes(sent.slice(i, i + QUOTE_FRAG_LEN))) return true
  }
  return false
}

/** 出处指针审计结果(只审计不 gate,见 auditPointers)。 */
export interface PointerAudit {
  /** 抽到的文件型指针总数(去重后)。 */
  total: number
  /** 存在性命中的条数。 */
  hit: number
  /** 未命中的指针原文(去重后,供回跳核对)。 */
  missing: string[]
  /** 验不了的指针(exists 抛错:探针不可用 ≠ 文件不存在,不进 missing)。 */
  unverified: string[]
  /** 命中率 = hit / total(无指针时不构造本对象,调用方用 null 区分)。 */
  hitRate: number
}

/** 行尾标点:剥掉,不属于路径。 */
const PTR_TRAIL = /[，。、；;,.!?！？:：)）》】"'“”‘’]+$/

/**
 * 出处指针抽取(pointerAudit 上游)。
 * 只抽**文件型**指针——含 `/` 的路径(`live/run_live.py`)或 `tickets/NN` 形。
 * - backtick 段、`[事实,…]`/`(事实,…)` 出处位、纯文本裸路径都扫;
 * - `:行号`/`:行-行` 剥掉(只验文件存在,不验行号);
 * - `spec §Solution` 这类节引用无法定位 → 不抽(不算缺失,免得逼模型编路径)。
 * 返回去重后的指针原文(不含行号)。
 */
export function extractPointers(text: string): string[] {
  const found = new Set<string>()
  const push = (raw: string): void => {
    let p = raw.trim().replace(PTR_TRAIL, '')
    // 剥行号:`path:162` / `path:162-172` / `tickets/02:8`。
    const m = p.match(/^(.+?):\d+(?:-\d+)?$/)
    if (m) p = m[1]
    p = p.replace(PTR_TRAIL, '').trim()
    if (p === '' || !p.includes('/')) return
    // 路径字符白名单:字母数字中文._-/ 开头,还允 `./`/`../`/`.data_live` 形
    // (前导点是相对路径/点目录的合法写法,不是标点)。
    if (!/^(?:\.{1,2}\/)?\.?[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5.\-/]*$/u.test(p)) return
    found.add(p)
  }
  // 三个带标记位的来源同形:抽第一段(段内节后缀如"docs/spec.md §Solution"只取前半)。
  // 裸 tickets/裸路径整段即指针(无捕获组),用 collectWhole。
  const collect = (re: RegExp): void => {
    for (const m of text.matchAll(re)) {
      const first = m[1].split(/\s+/)[0]
      if (first) push(first)
    }
  }
  const collectWhole = (re: RegExp): void => {
    for (const m of text.matchAll(re)) {
      push(m[0].trim())
    }
  }
  // backtick 段:`live/run_live.py:162-172` / `archive/YYYY-MM.zip`。
  collect(/`([^`\n]+)`/g)
  // 出处位:[事实,docs/architecture.toml](方括号,实测模型常用) / (事实,…) (圆括号)。
  // [事实,spec §Solution]无 slash,自动落掉。
  collect(/[(（](?:事实|推理|价值判断)[,，]\s*([^)）\n]+?)[)）]/g)
  collect(/\[(?:事实|推理|价值判断)[,，]\s*([^\]\n]+?)\]/g)
  // 裸 tickets/NN:tickets/02:8(行号照剥)。
  collectWhole(/\btickets\/\d+[^\s，。、；;,)）】"'“”‘’`]*/g)
  // 纯文本裸路径:docs/foo.md(前后是空白/标点/行首尾,不在 backtick 与出处位里)。
  // 必须带小写扩展名才算(免得把"a/b"这种措辞当路径)。
  collectWhole(/(^|[\s，。、；;(\[（【"'“”‘’])(?:\.{1,2}\/)?\.?[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5.\-/]*\.[a-z0-9]{1,5}(?=$|[\s，。、；;,)）】"'“”‘’])/gu)
  return [...found]
}

/**
 * 出处指针审计:抽到的文件型指针逐条调 `exists` 验存在性。
 * 只审计不 gate——调用方只记录、不停机(跟 QUOTE_HIT_ALERT 同一哲学):
 * 幻觉指针和"文件在生产检出所以对不上"要区分,前者是模型问题,后者是环境问题,
 * 审计只给"命中率 + 缺失清单",不断言是哪一种。
 * `exists` 抛错 = 探针不可用,进 unverified(验不了 ≠ 不存在,不进 missing)。
 * 无文件型指针时返回 null(与"0 命中"区分开,跟 quoteAudit.hitRate=null 同一哲学)。
 */
export function auditPointers(text: string, exists: (p: string) => boolean): PointerAudit | null {
  const pointers = extractPointers(text)
  if (pointers.length === 0) return null
  const missing: string[] = []
  const unverified: string[] = []
  let hit = 0
  for (const p of pointers) {
    try {
      if (exists(p)) hit++
      else missing.push(p)
    } catch {
      unverified.push(p)
    }
  }
  return { total: pointers.length, hit, missing, unverified, hitRate: hit / pointers.length }
}

/**
 * 缺口抽取(gap-age 上游):从双方输出里抓"缺什么"的行。
 * 只认三类缺口行——
 * - `[缺失] …` 整行(建构者关键断言分类第 8 类);
 * - 含"缺失/无实测/无采样/未采样/缺…/待补/需补"短语的行;
 * - 「本轮变化」段的"新缺口:…"行。
 * 返回归一化(去空白标点,见 normalizeAnswer)后去重的原文,供 gapAge 按轮比对。
 */
export function parseGaps(text: string): string[] {
  const seen = new Map<string, string>()
  const push = (raw: string): void => {
    const s = raw.replace(/^[\s\d.\-|*#>…()（）:：]+/, '').trim()
    if (s === '') return
    const key = normalizeAnswer(s)
    if (key === '' || seen.has(key)) return
    seen.set(key, s.length > 80 ? `${s.slice(0, 80)}…` : s)
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    if (/^[([]?缺失[\])）:]/.test(line) || line.includes('[缺失]')) { push(line.replace(/\[缺失\]/g, '').trim() || line); continue }
    if (/缺失|无实测|无采样|未采样|缺du采样|需补|待补|标缺失|仍缺/.test(line)) { push(line); continue }
    const m = line.match(/^新缺口\s*[:：]\s*(.+)$/)
    if (m) push(m[1])
  }
  return [...seen.values()]
}

/** 缺口存活记录:同一缺口从哪轮活到哪轮。 */
export interface GapSpan {
  /** 缺口原文(首见轮的写法)。 */
  gap: string
  /** 首见轮。 */
  firstRound: number
  /** 末见轮(之后即被补上或不再提)。 */
  lastRound: number
  /** 存活轮数 = lastRound - firstRound + 1。 */
  age: number
}

/**
 * 缺口年龄:同一缺口(归一化比对)连续出现几轮。
 * 输入每轮抽好的缺口(调用方用 parseGaps 逐轮抽);中断一轮即分段,
 * 同一文本在 R1 与 R3 出现但 R2 缺席 → 记两段,不连起来。
 * 只说事实(哪条活了几轮),不拦停机——调用方(收尾/报告)只加"未覆盖"声明。
 */
export function gapAge(roundGaps: Array<{ round: number; gaps: string[] }>): GapSpan[] {
  const all: GapSpan[] = []
  const active = new Map<string, GapSpan>()
  const ordered = [...roundGaps].sort((a, b) => a.round - b.round)
  for (const { round, gaps } of ordered) {
    const keys = new Set<string>()
    for (const g of gaps) {
      const key = normalizeAnswer(g)
      if (key === '') continue
      keys.add(key)
      const cur = active.get(key)
      if (cur) {
        cur.lastRound = round
        cur.age = round - cur.firstRound + 1
      } else {
        const span: GapSpan = { gap: g, firstRound: round, lastRound: round, age: 1 }
        active.set(key, span)
        all.push(span)
      }
    }
    // 这轮没出现的段即关闭(不再延长);后轮再出现则另起一段。
    for (const key of [...active.keys()]) {
      if (!keys.has(key)) active.delete(key)
    }
  }
  return all.sort((a, b) => a.firstRound - b.firstRound || a.lastRound - b.lastRound)
}

/** 由两侧原文构造一轮记录(解析只做一次,判定与审计共用同一份输入)。 */
export function toDebateRound(
  round: number,
  builderOut: string,
  challengerOut: string,
  prevCombined: string,
  builderRelayChars = 0,
  exists?: (p: string) => boolean,
  parseMetaOverride?: { builder: RoundParseMeta; challenger: RoundParseMeta },
  prevRound?: DebateRound,
): DebateRound {
  const currCombined = [builderOut, challengerOut].join('\n\n')
  // v4:新增判定优先只看双方「本轮变化」段(整篇找信号词永远命中)。
  // 任一方缺这一段(旧格式/模型漏写)才回落整篇比对,保持向后兼容。
  const prevChanges = changesOf(prevCombined)
  const currChanges = changesOf(currCombined)
  const hasNewInfo = prevChanges !== '' && currChanges !== ''
    ? detectNewInfo(prevChanges, currChanges)
    : detectNewInfo(prevCombined, currCombined)
  const bCtl = parseRoundControl(builderOut, 'builder', round)
  const cCtl = parseRoundControl(challengerOut, 'challenger', round)
  const bUsable = isControlUsable(bCtl)
  const cUsable = isControlUsable(cCtl)
  const pendingItems = pendingTexts(cCtl.control)
  const record: DebateRound = {
    round,
    builderAnswer: bUsable ? bCtl.control.answer : parseAnswer(builderOut),
    builderAgree: bUsable ? bCtl.control.agree : parseAgree(builderOut),
    challengerAnswer: cUsable ? cCtl.control.answer : parseAnswer(challengerOut),
    challengerAgree: cUsable ? cCtl.control.agree : parseAgree(challengerOut),
    hasNewInfo,
    builderRelayChars,
    protoVersion: STOP_PROTOCOL_VERSION,
    pendingItems,
    quoteAudit: auditQuotes(builderOut, challengerOut),
    // H3 结构门留痕:任一方缺三段即记(只审计不 gate,旧记录缺它即 undefined)。
    malformedSides: (() => {
      const b = missingSections(builderOut)
      const c = missingSections(challengerOut)
      return b.length === 0 && c.length === 0 ? null : { builder: b, challenger: c }
    })(),
    // exists 没给(纯函数单测/旧调用) → 不验,记 null(无指针与没验都用 null,都是"无可审计数")。
    pointerAudit: exists ? auditPointers(currCombined, exists) : null,
    schemaVersion: ROUND_SCHEMA_VERSION,
    builderControl: bCtl.control,
    challengerControl: cCtl.control,
    parseMeta: parseMetaOverride ?? { builder: bCtl.meta, challenger: cCtl.meta },
  }
  record.metrics = computeRoundMetrics(record, prevRound)
  return record
}

/** 由一轮记录判共识收敛(双方显式 agree 且归一化答案一致)。 */
export function roundConverged(r: DebateRound): boolean {
  return isConverged(r.builderAgree, r.challengerAgree, r.builderAnswer, r.challengerAnswer)
}

/**
 * 上限处一致(convergedAtCap):最后一轮才判出双方 agree。
 * 这是"上限撞线"而不是"提前收敛":就算判据完全真实,模型也是一路谈到没轮次才收,
 * 用户该知道的是"轮数是不是刚好",而不是"收没收敛"。
 * 所以它不是第四种停机原因,而是 convergence 的一个修饰位——只影响说法,不影响停机。
 */
export function convergedAtCap(stopReason: string | null, rounds: DebateRound[], maxRounds: number): boolean {
  if (stopReason !== 'convergence') return false
  if (rounds.length !== maxRounds) return false
  if (maxRounds <= 1) return false
  const last = rounds[rounds.length - 1]
  return last !== undefined && roundConverged(last)
}

/**
 * 覆盖饱和判定(ADR-0004):一整轮无新增信息即停。
 * v4 追加焦点停滞:未决清单连续两轮逐条相同 → 谈不动了,同样停机。
 * S13 追加议题循环:清单在变但连续 4 轮清不空、答案各自不动 → 提前收尾,
 * 不值得烧到上限轮(线上 20 轮局 R15-R20 全在"横连贯"一格里打转)。
 * 调用方每轮结束后传入本轮记录;返回 true 表示已饱和应当停机。
 */
export function isSaturated(rounds: DebateRound[]): boolean {
  if (rounds.length === 0) return false
  const last = rounds[rounds.length - 1]
  if (last.hasNewInfo === false) return true
  if (pendingStalled(rounds)) return true
  return isTopicLoop(rounds)
}

export function evaluateStopDecision(rounds: DebateRound[], maxRounds: number): StopReason | null {
  const last = rounds[rounds.length - 1]
  if (!last) return null
  const agreed = roundConverged(last)
  const gates = evaluateStopGates(rounds, maxRounds)
  const auditBlocked = last.metrics?.blockedByAudit === true
  const prevAuditBlocked = rounds.length >= 2 ? rounds[rounds.length - 2]?.metrics?.blockedByAudit === true : false
  if (rounds.length < 2) {
    // S29: first round may align but must not be reported as converged.
    if (agreed) return 'framework_aligned'
    if (auditBlocked) return 'evidence_insufficient'
    return isSaturated(rounds) ? 'saturation' : null
  }
  if (agreed) {
    // S29/S30 convergence gate.
    if (auditBlocked) return prevAuditBlocked ? 'evidence_insufficient' : 'framework_aligned'
    // noMaterialChange 只作观测信号(见 evaluateStopGates 注释):双方 agree 且答案一致、
    // 门控全过时即收敛,不再因模型在"本轮变化"里复述立场(hasNewInfo=true)空烧轮次。
    if (gates.minRoundsMet && gates.answersAligned && gates.highPriorityPendingCleared) return 'convergence'
    return 'framework_aligned'
  }
  if (auditBlocked && prevAuditBlocked) return 'evidence_insufficient'
  if (isSaturated(rounds)) return 'saturation'
  if (rounds.length >= maxRounds) return 'maxRounds'
  return null
}

/** 辩论单状态机。 */
export type DebateStatus = 'idle' | 'running' | 'done' | 'failed' | 'stopped'
export type StopReason = 'convergence' | 'saturation' | 'maxRounds' | 'manual' | 'framework_aligned' | 'evidence_insufficient'

export function normalizeStopReason(v: unknown): StopReason | null {
  if (v === 'budget_exhausted') return 'maxRounds' // compat alias
  if (v === 'manual_stop') return 'manual' // compat alias
  return v === 'convergence' || v === 'saturation' || v === 'maxRounds' || v === 'manual' || v === 'framework_aligned' || v === 'evidence_insufficient' ? v : null
}

export type ErrorGrade = 'retriable' | 'degradable' | 'fatal'

export interface DebateErrorRecord {
  stage: DebateStage | 'unknown'
  code: string
  message: string
  grade: ErrorGrade
  attempt?: number
  repair_attempted?: boolean
  action: string
}

export function classifyDebateError(err: unknown, stage: DebateErrorRecord['stage'], attempt?: number, repairAttempted?: boolean): DebateErrorRecord {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown error')
  const message = raw && raw !== 'undefined' && raw !== 'null' ? raw : 'unknown error'
  const lower = message.toLowerCase()
  let grade: ErrorGrade = 'fatal'
  let code = 'unknown_error'
  let action = '新开一局并检查模型/配置'
  if (lower.includes('aborted') || lower.includes('cancel')) {
    grade = 'fatal'
    code = 'aborted'
    action = '用户中止；如需继续请新开一局'
  } else if (lower.includes('timeout') || lower.includes('network') || lower.includes('fetch') || lower.includes('econn') || lower.includes('502') || lower.includes('503') || lower.includes('504')) {
    grade = 'retriable'
    code = 'transient_transport'
    action = '检查代理/网络后重试该局'
  } else if (lower.includes('no function call') || lower.includes('tool_call') || lower.includes('protocol')) {
    grade = 'fatal'
    code = 'tool_protocol'
    action = '新开一局；避免在同一坏历史上重投'
  } else if (stage === 'synth') {
    grade = 'degradable'
    code = 'synth_failed'
    action = '已降级为结构化兜底；可重开一局重新制图'
  } else if (lower.includes('route') || lower.includes('model')) {
    grade = 'fatal'
    code = 'model_route'
    action = '检查模型路由/配置后新开一局'
  }
  return { stage, code, message, grade, attempt, repair_attempted: repairAttempted, action }
}

export type DebateStage = 'framing' | 'dispute' | 'evidence' | 'convergence_check' | 'synth'

export function computeDebateStage(rounds: DebateRound[], status: DebateStatus): DebateStage {
  if (status === 'done' || status === 'failed' || status === 'stopped') {
    // synth if we reached terminal mapping phase; keep simple.
    if (rounds.length > 0) return 'synth'
  }
  if (rounds.length === 0) return 'framing'
  const last = rounds[rounds.length - 1]
  const hasEvidence = [last.builderControl, last.challengerControl].some(c => (c?.claims.length ?? 0) > 0 || (c?.evidence.length ?? 0) > 0)
  if (roundConverged(last)) return 'convergence_check'
  if (hasEvidence) return 'evidence'
  return 'dispute'
}

export interface StopGateReport {
  minRoundsMet: boolean
  agreed: boolean
  answersAligned: boolean
  highPriorityPendingCleared: boolean
  noMaterialChange: boolean
  unmet: string[]
}

/**
 * 真收敛门(S29/S30 + 2026-12 复盘校正):
 * 双方 agree + 答案归一化一致 + 至少 2 轮 + 高优先未决已清 + 审计通过。
 * 旧口径还硬卡 `hasNewInfo === false`("本轮零新增"),但线上 R2~R5 两方已一字不差接受同一答案,
 * 只在「本轮变化」里复述立场或顺带提"缺口/补充" —— 判据永远 false、烧满上限,
 * 把"真收敛"误报成"框架一致",结论还被标成"压线共识"。
 * 因此 noMaterialChange 降为观测信号(仍如实回报、报告可见),不再拦收敛;
 * 真没谈透的场景由「高优先未决」与「审计门」拦住,不由措辞灵敏度拦。
 */
export function evaluateStopGates(rounds: DebateRound[], maxRounds: number): StopGateReport {
  const last = rounds[rounds.length - 1]
  const agreed = last ? roundConverged(last) : false
  const answersAligned = last ? normalizeAnswer(last.builderAnswer) !== '' && normalizeAnswer(last.builderAnswer) === normalizeAnswer(last.challengerAnswer) : false
  const minRoundsMet = rounds.length >= 2
  const highPriorityPendingCleared = !last?.challengerControl?.pending?.some(p => p.priority === 'high')
  const noMaterialChange = last ? last.hasNewInfo === false : false
  const unmet: string[] = []
  if (!minRoundsMet) unmet.push('min_rounds')
  if (!agreed) unmet.push('agree')
  if (!answersAligned) unmet.push('answers_aligned')
  if (!highPriorityPendingCleared) unmet.push('high_priority_pending_cleared')
  if (last?.metrics?.blockedByAudit) unmet.push(...(last.metrics.reasons.length > 0 ? last.metrics.reasons : ['audit_blocked']))
  void maxRounds
  return { minRoundsMet, agreed, answersAligned, highPriorityPendingCleared, noMaterialChange, unmet }
}

/** 辩论配置(v0.2:只留三模型+轮数,问题/题型/lens/背景全自动)。 */
export interface DebateConfig {
  /** 建构者路由,如 { provider: 'local-proxy', model: 'free-auto' }。 */
  builder: { provider: string; model: string }
  /** 挑战者路由,默认与建构者相同(单模型双角色)。 */
  challenger: { provider: string; model: string }
  /** 制图员路由,默认复用建构者(ADR-0006:新会话即算独立)。 */
  synthesizer: { provider: string; model: string }
  /** 最大交锋轮数,默认 5,钳制上限见 host 的 MAX_ROUNDS_CAP。 */
  maxRounds: number
  /** 方法论规格 id(缺省 munger-v1;none=不注入通用骨架,供同题对照)。 */
  methodology?: MethodologyId
  /**
   * 建单时的钳制留痕(如实收 "30" 按上限 20 跑,静默丢配置比报错更糟)。
   * 没被钳就不设,调用方用 undefined 区分"用户原意"与"被钳过"。
   */
  note?: string
  /**
   * 目标工作区:辩手读文件的根目录(评审别家工程时填,如 D:\...\ai_proxy;空=沿用发起会话 cwd)。
   * host 建单即校验存在性,不存在直接报错,不等开题才挂。
   */
  targetCwd?: string
  /**
   * 自动判断结果(工具执行时从 parent 会话提取,面板不填):
   * question 由触发语/最近会话合成,questionType/lenses 由 classifyQuestion 定,
   * context 由 extractSessionContext 提炼。
   */
  auto?: {
    question: string
    questionType: QuestionType
    lenses: string[]
    context: string
  }
}

/** 背景包上限:防爆 token,超长由 host 截断。 */
export const CONTEXT_MAX_LEN = 4000

/** 跨轮交棒载荷上限:只传对方结论摘要 + 本轮变化,详细论证按此上限头尾截断(B4/S2)。 */
export const HANDOFF_MAX_CHARS = 2400

/**
 * 单轮「详细论证」篇幅预算(v4 聚焦)。实测 2026-10 跑局:10 轮共 10.9 万字,
 * 挑战者单轮 4000~8157 字,其中大半是重述上一轮已结项 + 复述对方原文。
 * 望文生义的"写全"不等于论证质量,砍掉重述反而更容易读懂。
 */
export const ROUND_DETAIL_MAX_CHARS = 1800

/** 篇幅预算要求(建构者/挑战者共用,措辞一致才不会被选择性执行)。 */
function budgetLines(): string[] {
  return [
    `篇幅预算(硬约束,超了就删重述,不要删结论):`,
    `   ## 结论摘要:≤8 行(其中开头三行是 framing,不算立场正文);`,
    `   ## 详细论证:≤${ROUND_DETAIL_MAX_CHARS} 字;`,
    `   ## 本轮变化:≤3 行。`,
    `   不要复述对方原文超过两句,不要重抄上一轮已结项的内容;引用只需给短语 + 轮次。`,
  ]
}

/** 默认配置(v0.2:只留三模型+轮数,问题/题型/lens/背景全自动;三角色统一 free-auto)。 */
export const DEFAULT_CONFIG = {
  builder: { provider: 'local-proxy', model: 'free-auto' },
  challenger: { provider: 'local-proxy', model: 'free-auto' },
  synthesizer: { provider: 'local-proxy', model: 'free-auto' },
  maxRounds: 5,
  methodology: DEFAULT_METHODOLOGY_ID as MethodologyId,
}

/**
 * 自动题型分类(v0.2 关键词启发式,后续可换模型分类):
 * 评审信号(满足/达标/符合/验证/评审/架构.*需求) → review;
 * 权衡信号(还是/权衡/优先/取舍/代价) → tradeoff;
 * 因果信号(为什么/怎么/原因/失败/慢/排查) → causal;
 * 否则 → selection。
 */
export function classifyQuestion(question: string): { questionType: QuestionType; lenses: string[] } {
  const q = question
  if (/满足|达标|符合|验证|评审|对照|达到|能不能|能否/.test(q)) return { questionType: 'review', lenses: defaultLensIds('review') }
  if (/还是|权衡|优先|取舍|代价|值得/.test(q)) return { questionType: 'tradeoff', lenses: defaultLensIds('tradeoff') }
  if (/为什么|怎么|原因|失败|慢|排查|解释|如何定位/.test(q)) return { questionType: 'causal', lenses: defaultLensIds('causal') }
  return { questionType: 'selection', lenses: defaultLensIds('selection') }
}

/** 会话事件最小面:提炼背景包所需子集,结构化防御读取。 */
export interface SessionEventLike {
  readonly type: string
  readonly data?: unknown
  [key: string]: unknown
}

/** 文本块最小面。 */
interface BlockLike {
  readonly type?: unknown
  readonly text?: unknown
}

/** 从未知结构里尽力抽文本块。 */
function blocksText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const b of content) {
    if (b !== null && typeof b === 'object' && (b as BlockLike).type === 'text') {
      const t = (b as BlockLike).text
      if (typeof t === 'string') parts.push(t)
    }
  }
  return parts.join('\n')
}

/** 从消息对象里尽力抽文本(兼容 content / text / message.content)。 */
function messageText(msg: unknown): string {
  if (typeof msg === 'string') return msg
  if (msg === null || typeof msg !== 'object') return ''
  const m = msg as Record<string, unknown>
  for (const key of ['content', 'text', 'body']) {
    const t = blocksText(m[key])
    if (t.trim() !== '') return t
  }
  if (m.message !== undefined) return messageText(m.message)
  return ''
}

/**
 * 从 parent 会话事件提炼背景包(v0.2):
 * 取最近 N 条 user/assistant 消息文本,去工具结果与系统提示,拼成背景。
 * 返回 '' 表示无可用背景(新会话)。
 */
export function extractSessionContext(events: SessionEventLike[], maxChars = CONTEXT_MAX_LEN, maxMessages = 40): string {
  const texts: string[] = []
  for (let i = events.length - 1; i >= 0 && texts.length < maxMessages; i--) {
    const ev = events[i]
    if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue
    const data = ev.data as Record<string, unknown> | undefined
    const source = data?.source as Record<string, unknown> | undefined
    // 子代理 relay/系统注入不是用户与助手对话,进入提炼 prompt 只会稀释指代对象。
    if (source?.kind === 'agent-message' || source?.kind === 'agent-instructions'
      || source?.kind === 'runtime-context' || source?.kind === 'skill-catalog' || source?.kind === 'time-context') continue
    const t = messageText(data?.message ?? data?.content ?? data).trim()
    // 只排除明确的控制指令/面板镜像与无信息确认,不要因正文提及内部工具名而丢整条历史。
    if (t === '' || isDebateContextNoise(t)) continue
    // 指代型承接语(如"请再次就这个问题辩论吧")不含任何问题实体,留着只会稀释背景、
    // 让辩手误把指令当讨论对象;真问题(即使短,如"上 K8s?")保留。
    const stripped = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
      .replace(/^\[?Model\s*:[^\n]*\n?/i, '').trim()
    // 里程碑/小结行常是会话里唯一记载具体辩题与已决结论的地方,保留供指代消解;
    // 只去模型自报头、系统提示与无信息承接语。
    if (stripped === '' || isContinuationHint(stripped)) continue
    texts.unshift(stripped)
  }
  const joined = texts.join('\n\n---\n\n')
  return joined.length > maxChars ? joined.slice(-maxChars) : joined
}

function isDebateContextNoise(text: string): boolean {
  const t = text.trim()
  // 对话区镜像一律可识别:开局 ⚔ / 开写 ⏳ / 开题 📌 / 轮次小结 📍 / 轮次交锋第 /
  // 成果地图 / 收尾 ✅🛑 / 文档 📄 / 告警 ⚠⚠️ / 加粗标题 **交锋…(onSide 标题带 **,^交锋第 认不出,必须另列)。
  // v0.15:主节点改用 source.kind='user' 展开气泡,故 📌/📍 必须一并纳入噪声,
  // 否则下一次启动会把上局「📍 第 N 轮小结」误认成新辩题。
  if (/^(?:辩论单|⚔|⏳|📌|📍|辩论开题|交锋第|成果地图|✅|🛑|📄|⚠|⚠️|\*\*|开放辩论)/.test(t)) return true
  // hold 拉起语/系统注入的占位指令一律视为噪声,绝不当辩题。
  if (/debate_hold_foreground|已后台启动|请循环执行/.test(t)) return true
  return /^(?:(?:那请)?继续(?:处理|吧)?|好|好的|收到|嗯|明白|了解|确认|ok|okay)(?:[，,、\s]*(?:(?:我)?(?:继续(?:处理|吧)?|处理)|收到|好的?))*[。！!，,\s]*$/i.test(t)
}

/** 镜像噪声判定(导出:host 的 lastUserText 与此处同源,别各写一份正则)。 */
export function isMirrorNoise(text: string): boolean {
  return isDebateContextNoise(text)
}

/** transcript 条目。role 只有三生产者 + system(裁判已移除,无 'judge' 生产者,不留死取值)。 */
export interface TranscriptEntry {
  seq: number
  role: 'builder' | 'challenger' | 'synthesizer' | 'system'
  round: number
  text: string
}

/**
 * 成果地图五件套(ADR-0001)。
 * v0.1 只产 markdown 文本:mapText 是真产物;结构化字段暂不解析,stepSynthesize 返 null 占位,
 * 不返"lenses 仅名 + 四表全空"的空壳(空壳冒充解析结果)。
 */
export interface DebateMap {
  lenses: Array<{ name: string; claim: string }>
  arguments: Array<{ claim: string; reasons: string[]; counterExamples: string[]; confidence: number }>
  grounding: Array<{ statement: string; kind: ClaimKind; status: ClaimStatus; source?: string }>
  disputes: Array<{ topic: string; agreed: boolean; kind: 'fact' | 'value' | null; detail: string }>
  gaps: Array<{ missing: string; howToFill: string }>
}

export function buildBuilderPrompt(
  question: string,
  lenses: LensTemplate[],
  questionType: QuestionType,
  context = '',
  methodology: MethodologySpec = resolveMethodology(),
): string {
  const answerSpec = answerSpecOf(questionType)
  const lensList = lenses.map((l) => `- ${l.name}: ${l.description}`).join('\n')
  const ctxBlock = context.trim() !== '' ? `\n背景(前面会话已定,须遵守:已排除的不再铺,已验证的不再争,术语沿用,已决边界不重开):\n${context.trim()}\n` : ''
  const baseline = methodology.baseline(questionType)
  return [
    `你是建构者(builder)。任务:为下面的开放性论证题把答案空间铺满,不许提前收敛到单一结论。`,
    `边界:你是被辩论链路调用的子 agent,首要产出是文本论证。但你手里的文件读取/检索/shell/网络工具该用就用:凡是能外部检验的事实,优先用工具查证再写,查不到才标缺失。`,
    `找文件预算:用 glob/grep 找目标文件最多试 3 次(含换关键词/换目录),找不到就标"缺失(文件不在工作区)"然后基于题面继续写,不许无限翻目录。`,
    ``,
    `问题: ${question}`,
    ctxBlock,
    `题型: ${questionType}`,
    ...(baseline !== '' ? [baseline] : []),
    `你负责的视角(lens):`,
    `${lensList}`,
    ``,
    `要求:`,
    `0. 先提炼主问题(framing):在「## 结论摘要」开头固定三行「主问题:」(这道题真正要裁决的一件事,不是题面改写)、「判据:」(按什么目标函数比候选:收益/风险/适配/持有期,写清谁优先)、「价值判断:」(主问题里藏的偏好归属,不许伪装成事实);没写清就不许往下铺细节。`,
    `1. 列出候选主张(允许多个并列),每个配支撑理由与置信度(0~1)。`,
    `2. 每条关键断言先分类型:事实(可外部检验)/推理(链条)/价值判断(偏好,只记录归属)。`,
    `4. 事实必须带出处指针(如"需求 §3.2");没有出处的"能"一律标为缺失,不许写成"能"。`,
    `5. 禁用黑话:大概能、基本满足、总体可行、原则上可以、差不多、应该没问题。`,
    ...budgetLines(),
    `6. 同时自报你的模型身份,格式:MODEL:<provider>/<model>。你没有环境查询工具,如实填你被配置的模型名;不知道就写 MODEL:unknown,不许编造。`,
    `7. 停机信号:本段固定两行,单独成段放在最后,不要写进三段正文里(host 解析用):`,
    `   agree=false`,
    `   ${answerSpec}`,
    `8. 输出必须分三段,段标题原样保留(面板按段折叠渲染):`,
    `   ## 结论摘要`,
    `   ## 详细论证`,
    `   ## 本轮变化`,
    `9. 各段内容:结论摘要=5 行内本轮立场 + 最关键的一条支撑/缺失;详细论证=候选主张与表格全放这里;本轮变化=相对上一轮**只写**新增/让步/新缺口各一条,没有就写"无"——这段是 host 判定饱和的唯一依据,写成套话会让辩论空转。`,
  ].join('\n')
}

/**
 * 组装建构者交锋轮 prompt(常驻与一次性共用)。
 * 之前建构者交锋轮复用挑战者 prompt(角色错位),这里改为建构者自己的回合:
 * 逐条回应挑战(接受或守住)、可修正答案、必须报本轮变化。
 */
/**
 * 组装建构者交锋轮 prompt(常驻与一次性共用)。
 * 之前建构者交锋轮复用挑战者 prompt(角色错位),这里改为建构者自己的回合:
 * 逐条回应挑战(接受或守住)、可修正答案、必须报本轮变化。
 */
export function buildBuilderRoundPrompt(
  question: string,
  challengerOutput: string,
  round: number,
  maxRounds: number,
  context = '',
  focus = '',
  methodology: MethodologySpec = resolveMethodology(),
): string {
  const ctxBlock = context.trim() !== '' ? `\n背景(前面会话已定:已验证的不再争,术语沿用,已决边界不重开):\n${context.trim()}\n` : ''
  const focusBlock = focus.trim() !== '' ? `\n${focus.trim()}\n` : ''
  // 交锋轮签名没有题型参数:现场分类,不扩散签名(两处 host 调用点都不用动)。
  const qType = classifyQuestion(question).questionType
  const answerSpec = answerSpecOf(qType)
  const baseline = methodology.baseline(qType)
  return [
    `你是建构者(builder)。这是第 ${round}/${maxRounds} 轮交锋——挑战者刚给了你上一轮的挑战,你要回应它。`,
    `边界:你是被辩论链路调用的子 agent,首要产出是文本论证。但你手里的文件读取/检索/网络工具该用就用:守不住的事实断言要用工具查证后再守,查不到就承认并改成缺失。`,
    `找文件预算:glob/grep 最多试 3 次,找不到就标"缺失(文件不在工作区)"。`,
    ``,
    `问题: ${question}`,
    ctxBlock,
    focusBlock,
    ...(baseline !== '' ? [baseline] : []),
    `挑战者本轮输出:`,
    `${challengerOutput}`,
    ``,
    `要求:`,
    `0. 交锋轮先核对 framing:若挑战者指出主问题/判据错,先在「## 结论摘要」开头按开题格式重写三行「主问题:/判据:/价值判断:」,再逐条回应;若没被挑战,原三行照抄,不许悄悄换判据。`,
    `1. 逐条回应挑战:有编号清单时**按编号**逐条给结论(接受并说明改成什么 / 守住并给证据指针 / 部分接受并划清边界),不许含糊带过,不许跳号。`,
    `2. 事实必须带出处指针;没有出处的"能"一律标为缺失。禁用黑话:大概能、基本满足、总体可行、原则上可以、差不多、应该没问题。`,
    ...budgetLines(),
    `3. 自报模型身份,格式:MODEL:<provider>/<model>;不知道就写 MODEL:unknown,不许编造。`,
    `4. 停机信号:本段固定两行,单独成段放在最后,不要写进三段正文里(host 解析用):`,
    `   agree=true/false(完全接受挑战者当前答案时才是 true)`,
    `   ${answerSpec}(接受对方时填对方答案原文,原文须已是普通读者能读懂的一句话)`,
    `5. 输出必须分三段,段标题原样保留(面板按段折叠渲染):`,
    `   ## 结论摘要`,
    `   ## 详细论证`,
    `   ## 本轮变化`,
    `6. 各段内容:结论摘要=5 行内本轮立场 + 最关键的一条支撑/缺失;详细论证=逐条回应与修正后的主张全放这里;本轮变化=相对上一轮**只写**新增/让步/新缺口各一条,没有就写"无"——这段是 host 判定饱和的唯一依据,写成套话会让辩论空转。`,
  ].join('\n')
}

/** 组装挑战者 prompt:必须先钢人化复述,再开火。 */
export function buildChallengerPrompt(
  question: string,
  builderOutput: string,
  history: string,
  round: number,
  maxRounds: number,
  context = '',
  focus = '',
  methodology: MethodologySpec = resolveMethodology(),
): string {
  const ctxBlock = context.trim() !== '' ? `\n背景(前面会话已定:已验证的不再挑战,已决边界不重开;挑战须引用对方本场原文):\n${context.trim()}\n` : ''
  const focusBlock = focus.trim() !== '' ? `\n${focus.trim()}\n` : ''
  // 交锋轮签名没有题型参数:现场分类,不扩散签名(两处 host 调用点都不用动)。
  const answerSpec = answerSpecOf(classifyQuestion(question).questionType)
  const challenge = methodology.challenge()
  return [
    `你是挑战者(challenger)。任务:打穿建构者的对照,专找四类洞:`,
    `1) 没覆盖的维度 2) 没覆盖的场景(常态/峰值/异常/增长) 3) 没证据的断言 4) 自相矛盾的推理。`,
    ...(challenge !== '' ? [challenge] : []),
    `边界:你是被辩论链路调用的子 agent,首要产出是文本论证。但你手里的文件读取/检索/shell/网络工具该用就用:挑战对方的事实断言时,优先用工具查证,用查到的原文打脸;查不到才标缺失。`,
    `找文件预算:用 glob/grep 找目标文件最多试 3 次,找不到就标"缺失(文件不在工作区)"然后基于对方原文继续挑战,不许无限翻目录。`,
    ``,
    `问题: ${question}`,
    ctxBlock,
    focusBlock,
    `当前第 ${round}/${maxRounds} 轮。`,
    history !== '' ? `此前历史摘要:\n${history}\n` : ``,
    `建构者上一轮输出:\n${builderOutput}`,
    ``,
    `要求:`,
    `1. 先钢人化复述:用自己的话复述对方最强的版本(≤3 句),复述不对本轮无效;复述里必须先点明你理解的「主问题」和「判据」,再开火——主问题/判据被偷换时,这本身就是一条挑战。`,
    `   若对方没在结论摘要给出「主问题:/判据:/价值判断:」三行,列为第一条挑战,不许先钻细节。`,
    `2. 每条挑战必须引用对方原文(给短语 + 轮次),承认有道理的部分写进 concession。`,
    `3. 只接受对方当前答案时才置 agree=true;agree=true 却写新答案视为无效。`,
    `4. 禁用黑话(同建构者)。同时自报模型身份,格式:MODEL:<provider>/<model>;没有环境查询工具,不知道就写 MODEL:unknown,不许编造。`,
    ...budgetLines(),
    `5. 停机信号:本段固定三行,单独成段放在最后,不要写进三段正文里(host 解析用,漏写会让收敛与停滞停机都失效):`,
    `   agree=true/false`,
    `   ${answerSpec}(接受对方时填对方答案原文,原文须已是普通读者能读懂的一句话)`,
    `   ${PENDING_LINE_SPEC}`,
    `6. 输出必须分三段,段标题原样保留(面板按段折叠渲染):`,
    `   ## 结论摘要`,
    `   ## 详细论证`,
    `   ## 本轮变化`,
    `7. 各段内容:结论摘要=5 行内打掉/保住了哪几条 + 本轮是否让步;详细论证=钢人化复述 + 逐条挑战 + concession 全放这里;本轮变化=相对上一轮**只写**新增挑战/收回挑战/新缺口各一条,没有就写"无"——这段是 host 判定饱和的唯一依据,写成套话会让辩论空转。`,
  ].join('\n')
}

/** 决策摘要段落标题(会话区收尾陈述从制图输出里抽这一段)。 */
export const DECISION_SECTION = '决策摘要'

/** 组装制图员 prompt:只读实录,不参辩(ADR-0002/0006)。 */
export function buildSynthesizerPrompt(
  question: string,
  transcript: string,
  questionType: QuestionType = 'selection',
  methodology: MethodologySpec = resolveMethodology(),
): string {
  const synth = methodology.synth()
  return [
    `你是制图员(synthesizer)。你没有参与前面的辩论,现在只读实录输出成果地图。`,
    `美德是忠实:不添油加醋,不磨平分歧,分歧如实保留。`,
    ``,
    `问题: ${question}`,
    ``,
    `辩论实录:`,
    `${transcript}`,
    ``,
    `输出分两大部分,顺序不能颠倒:`,
    ``,
    `## ${DECISION_SECTION}(放在最前面,给决策者看的一段话,总长 ≤500 字)`,
    `这段的读者是没参辩的决策者,不是参辩的模型——写给人看,不是写备忘录。`,
    `语言铁律三条(违反即不合格):`,
    `1. 术语第一次出现必须展开:不许扔"Goal 编排层""branch-only 注入"这种缩写就走,`,
    `   必须写成"Goal 编排层(跨会话的任务规划与分发)"——读者没读过实录,不展开就看不懂。`,
    `2. 依据不许只甩编号:不许写"dsh-subagent README169权限…[R3#8]"就完事,`,
    `   必须一句话说清内容("subagent 没有 workspace 参数,只能只读编排、写操作串行")——编号可留,但内容不能省。`,
    `3. 下一步必须可执行:每条写清查什么(哪份文档哪一节)/跑什么(哪条命令)/找谁确认(哪个仓的 owner),`,
    `   缺一不可;不许写"试点跑任务记耗时"这种没头没尾的话。`,
    ...(synth !== '' ? [synth] : []),
    `用下面五小段,每段短行,不要用表格:`,
    `- 结论:只答原问题,不谈过程——按题型形状写(见下),第一句必须能独立回答"用户下一步怎么办";不许以"本表只排…/k≤3…/辩了几轮…"这类过程限定开头。`,
    `- 收敛状况:单独一行。写清双方是否接受同一答案(收敛/单方接受/未收敛);这是战况汇报,和上面的结论各写各的,不许合并成一句。`,
    `- 关键分歧:没谈拢的点,每条一句话(价值排序不同还是事实没查清,写明)。`,
    `- 主要依据:支撑结论最硬的 2~3 条,每条一句话说清内容,可附[轮次引用]但不许只有编号;过程边界(如"本表只排 A 类任务")放这里当边界声明,不进结论。`,
    `- 建议下一步:2~3 条可执行动作(查什么/跑什么/找谁确认,缺一不可),附一条最大风险。`,
    `${answerShapeOf(questionType)}`,
    `这段会原样贴进用户对话区,是用户决定下一步的依据,所以必须自足:不依赖下面的地图也读得懂,不许出现"见上文""如上"这类指代。`,
    ``,
    `## 成果地图(五件套,放在决策摘要之后)`,
    `格式铁律:一律用分级列表(数字/短横缩进短行),不许用 Markdown 表格——成果会原样贴进对话区,对话区不渲染表格,竖线只会糊成一坨。`,
    `1. 视角清单:每行"lens 名:核心主张"。`,
    `2. 论证:每条主张分四行——主张 / 支撑理由 / 反例 / 置信度。`,
    `3. 依据:每条断言分四行——断言 / 类型(事实/推理/价值) / 状态(已支撑/推断/缺失/矛盾) / 出处指针。`,
    `4. 分歧:先列已一致(短行),再列真不一致,每条注明事实分歧还是价值排序分歧。`,
    `5. 缺口:每行"缺什么 + 建议补法(查文档/跑测试/压测/找人确认)"。`,
    `6. 不要输出 JSON，不要输出 undefined/null 占位，不要重复标题。`,
  ].join('\n')
}

export function buildSynthesizerRepairPrompt(original: string): string {
  return [
    '你上一条制图输出格式不完整。请只修格式，不改事实判断。',
    '必须包含且仅按此顺序输出两个顶级标题：',
    `## ${DECISION_SECTION}`,
    '## 成果地图(五件套,放在决策摘要之后)',
    '决策摘要下必须包含：结论、收敛状况、关键分歧、主要依据、建议下一步。成果地图必须包含1-5五个部分。',
    '不要输出 JSON/undefined/null/重复标题。下面是原文，请修复后完整重发：',
    '',
    original,
  ].join('\n')
}

export function isSynthesisUsable(text: string): boolean {
  const t = (text ?? '').trim()
  if (t === '') return false
  if (/^\s*(undefined|null)\s*$/i.test(t)) return false
  const hasDecision = new RegExp(`^##\\s*${DECISION_SECTION}`, 'm').test(t) || t.includes(`## ${DECISION_SECTION}`)
  const hasMap = /##\s*成果地图/.test(t)
  const hasNext = /建议下一步/.test(t)
  // allow short but structured synthesis (tests / minimal fallback text)
  return hasDecision && hasMap && hasNext
}

export function buildStructuredSynthesisFallback(input: {
  question: string
  rounds: DebateRound[]
  stopReason: StopReason | null
  maxRounds: number
  gapSpans?: GapSpan[]
}): string {
  const decision = buildFallbackSummary(input.question, input.rounds, input.stopReason, input.maxRounds, input.gapSpans)
  const last = input.rounds[input.rounds.length - 1]
  const builder = last?.builderAnswer?.trim() || '未给出'
  const challenger = last?.challengerAnswer?.trim() || '未给出'
  const pending = (last?.pendingItems ?? []).filter((s) => s.trim() !== '')
  const unresolved = pending.length > 0 ? pending : (input.gapSpans ?? []).filter(g => g.lastRound >= input.rounds.length).slice(0, 5).map(g => g.gap)
  const disagreements = builder !== challenger
    ? [`- 建构方最后立场：${builder}`, `- 挑战方最后立场：${challenger}`]
    : ['- 双方最终答案文本一致；如有分歧见未决清单/缺口。']
  const gaps = unresolved.length > 0
    ? unresolved.map((g) => `- 缺口：${g}\n  - 建议补法：补齐可核验证据后重开一局验证`)
    : ['- 缺口：无明确未决项记录\n  - 建议补法：按结论做一次小范围实测/文档核对']
  return [
    decision,
    '',
    '## 成果地图(五件套,放在决策摘要之后)',
    '1. 视角清单:',
    '- 建构方: 给出当前最可执行方案并说明依据。',
    '- 挑战方: 指出风险、缺口与反例。',
    '2. 论证:',
    `- 主张: ${builder}`,
    '  - 支撑理由: 见各轮“详细论证/结论摘要”。',
    '  - 反例: 见各轮挑战与未决清单。',
    '  - 置信度: 中（制图失败后结构化降级）',
    '3. 依据:',
    '- 断言: 本次结论基于辩论实录与判定记录',
    '  - 类型: 推理',
    '  - 状态: 推断',
    '  - 出处指针: 见 transcript / rounds 审计记录',
    '4. 分歧:',
    ...disagreements,
    '5. 缺口:',
    ...gaps,
  ].join('\n')
}

/** 从制图输出里抽决策摘要段(缺失返回 '',调用方用 buildFallbackSummary 兜底)。 */
export function extractDecisionSummary(synthText: string): string {
  return sectionOf(synthText, DECISION_SECTION)
}

/** 从制图输出里剥掉决策摘要段,只留五件套(面板展示用,避免会话/面板重复一遍)。 */
export function stripDecisionSummary(synthText: string): string {
  const re = new RegExp(`##\\s*${DECISION_SECTION}\\s*[\\s\\S]*?(?=\\n##\\s|$)`)
  return synthText.replace(re, '').trim()
}

/** 停机原因的人话(收尾陈述用)。cap=true 表示一致恰好撞在上限轮,要明说。 */
function stopReasonText(stopReason: string | null, rounds: number, cap = false): string {
  if (stopReason === 'convergence') {
    return cap
      ? `第 ${rounds} 轮双方接受同一答案,但这已经是上限轮(上限 ${rounds} 轮):共识是压线达成的,多给 1~2 轮可能谈得更透,也可能只是多耗一轮`
      : `第 ${rounds} 轮双方接受同一答案,共识收敛`
  }
  if (stopReason === 'saturation') return `${rounds} 轮后焦点停滞(未决清单连续两轮没变),提前收尾`
  if (stopReason === 'manual') return `跑到第 ${rounds} 轮手动收尾`
  return `跑满 ${rounds} 轮上限收尾`
}

/**
 * 单方接受判定(S13 跑满细分):stop=maxRounds 但一方已接受,且双方答案归一化一致
 * (只剩"数字摆法/定义口径"记账分歧,不是事实没查清)→ 结论可用,不是谈崩。
 * 与 roundConverged 的区别:这里只要求一方 agree(双 agree 即 converged,不会走到这)。
 * host 的 cap 进度提示与本函数同源,改了一处别忘了另一处。
 */
export function isOneSidedAccept(rounds: DebateRound[], stopReason: string | null): boolean {
  if (stopReason !== 'maxRounds' || rounds.length === 0) return false
  const last = rounds[rounds.length - 1]
  if (last === undefined) return false
  if (!last.builderAgree && !last.challengerAgree) return false
  if (roundConverged(last)) return false
  const b = last.builderAnswer
  const c = last.challengerAnswer
  return b !== '' && c !== '' && normalizeAnswer(b) === normalizeAnswer(c)
}
/** 有出处审计数的轮(可选字段缺失的老局/没验的轮一律按无审计处理,不猜)。 */
function hasPointerAudit(r: DebateRound): boolean {
  return r.pointerAudit !== undefined && r.pointerAudit !== null
}

/** 展示截断:各处"缺失清单/未覆盖"只列前 N 条,全文仍在 transcript,面板不做分页。 */
const MISSING_SHOW_MAX = 5
const UNCOVERED_SHOW_MAX = 3
const REPORT_UNCOVERED_MAX = 10
const PANEL_MISSING_SHOW_MAX = 2

/**
 * 兜底收尾陈述:制图员没吐出决策摘要段时,用判定数据拼一段自足的总结。
 * 只写有据可查的东西(双方最后答案/收敛与否/未决清单/引用统计),不替模型编结论。
 *
 * 跑满细分(线上 20 轮局的教训):stop=maxRounds 但一方已接受(如 R20 建构者 agree=true,
 * 只剩"数字摆法"记账分歧)≠ 谈崩——结论可用,只剩记账项。说法必须区分,
 * 不能一律写"跑满上限收尾"让用户以为白谈了 20 轮。
 */
export function buildFallbackSummary(
  question: string,
  rounds: DebateRound[],
  stopReason: string | null,
  maxRounds?: number,
  gapSpans?: GapSpan[],
): string {
  const last = rounds[rounds.length - 1]
  const n = rounds.length
  const b = last?.builderAnswer ?? ''
  const c = last?.challengerAnswer ?? ''
  const converged = last !== undefined && roundConverged(last)
  // 上限需要调用方给:rounds 里没有上限,猜上限等于实际轮数会把"提前收敛"误标成撞线。
  const cap = maxRounds !== undefined && convergedAtCap(stopReason, rounds, maxRounds)
  // 跑满但一方已接受:答案归一化一致(只差记账分歧) → 结论可用(同源判据见 isOneSidedAccept)。
  const oneSidedAccept = isOneSidedAccept(rounds, stopReason)
  const lines: string[] = [`## ${DECISION_SECTION}`]
  lines.push(`- 问题:${question}`)
  if (converged) {
    lines.push(`- 结论:双方收敛于「${b}」(用户下一步照此推进,先补齐成果地图「缺口」节里标缺失的项再动手;${stopReasonText(stopReason, n, cap)}。)`)
  } else if (oneSidedAccept) {
    // 谁接受就写谁的原文:归一化一致只保证"意思一样",原文可能不同,别张冠李戴。
    const accepted = last.builderAgree ? b : c
    const who = last.builderAgree && last.challengerAgree ? '双方'
      : last.builderAgree ? '建构方' : '挑战方'
    lines.push(`- 结论:基本可用。${who}已接受「${accepted}」(用户下一步照此推进),只剩记账分歧未合(数字摆法/定义口径,不是事实没查清)——跑满 ${n} 轮上限收尾,但结论不是白谈的。`)
  } else if (b !== '' || c !== '') {
    // 未收敛不给推荐:只列双方最后立场,"用户下一步怎么办"看分歧节,不替用户选。
    lines.push(`- 结论:未收敛,无推荐。建构方最后站「${b || '未给出'}」,挑战方最后站「${c || '未给出'}」(${stopReasonText(stopReason, n)})。`)
  } else {
    lines.push(`- 结论:未形成明确答案(${stopReasonText(stopReason, n)})。`)
  }
  // "基本可用"后不再跟"双方最终答案不一致":归一化一致的意思就是分歧只剩记账,跟一句"不一致"自相矛盾。
  if (!converged && !oneSidedAccept && b !== '' && c !== '') {
    lines.push(`- 关键分歧:双方最终答案不一致;属于事实没查清还是价值排序不同,需看成果地图「分歧」节。`)
  } else if (converged) {
    lines.push(cap
      ? `- 关键分歧:已无未决分歧,但这是在上限轮压线谈完的——分歧是真消了还是轮次到了才收的,看成果地图「分歧」节里 R${n} 轮的收法。`
      : `- 关键分歧:已无未决分歧;此前各轮争点见成果地图「分歧」节(保留历史争点)。`)
  }
  const quoted = rounds.reduce((a, r) => a + (r.quoteAudit?.quotedLines ?? 0), 0)
  const ptrTotal = rounds.reduce((a, r) => a + (r.pointerAudit?.total ?? 0), 0)
  const ptrMissing = rounds.flatMap((r) => r.pointerAudit?.missing ?? [])
  // 依据行说人话:兜底没有实录可读,写不出逐条内容,但至少不甩裸编号(编号没人记得住 R3#8 是什么)。
  lines.push(`- 主要依据:${n} 轮交锋支撑,挑战方累计引用建构方原文 ${quoted} 处;逐条依据与出处见成果地图「依据」节(文件指针命中另见下一行)。`)
  // 出处指针审计:只报数(命中 x/y),不 gate。老局/没验的轮记 unknown,不混进分母。
  // 口径:命中与缺失都按轮次累加(含重复出现),展示时才去重——分母分子同一口径。
  const ptrAudited = rounds.filter((r) => hasPointerAudit(r))
  if (ptrAudited.length > 0) {
    const hit = ptrAudited.reduce((a, r) => a + (r.pointerAudit?.hit ?? 0), 0)
    const missCount = ptrAudited.reduce((a, r) => a + (r.pointerAudit?.missing.length ?? 0), 0)
    const unverCount = ptrAudited.reduce((a, r) => a + (r.pointerAudit?.unverified.length ?? 0), 0)
    const uniqMissing = [...new Set(ptrMissing)].slice(0, MISSING_SHOW_MAX)
    lines.push(`- 出处核验:文件型指针累计 ${ptrTotal} 条,命中 ${hit} 条,未命中 ${missCount} 条${unverCount > 0 ? `,验不了 ${unverCount} 条(探针不可用,不是不存在)` : ''}${uniqMissing.length > 0 ? `;未命中:${uniqMissing.join('、')}${ptrMissing.length > uniqMissing.length ? ' 等' : ''}(可能是幻觉指针,也可能是文件不在工作区,需人工核对)` : ''}。`)
  }
  // 缺口年龄:一致达成时仍存活的缺口 = "本次一致没覆盖什么",只说事实不拦停机。
  const uncovered = (gapSpans ?? []).filter((g) => g.lastRound >= n)
  if (uncovered.length > 0) {
    const top = uncovered.slice(0, UNCOVERED_SHOW_MAX).map((g) => `「${g.gap}」(自 R${g.firstRound} 存活 ${g.age} 轮)`).join('、')
    lines.push(`- 未覆盖:本次一致未覆盖 ${uncovered.length} 条缺口:${top}${uncovered.length > UNCOVERED_SHOW_MAX ? ' 等' : ''}——先补再动手,别当成已解决。`)
  }
  const pending = last?.pendingItems ?? null
  if (pending !== null && pending.length > 0) {
    lines.push(`- 未决清单(${pending.length} 条):${pending.join(';')}`)
  }
  lines.push(`- 建议下一步:`)
  if (converged || oneSidedAccept) {
    // 收敛/基本可用 → 照此推进(先补缺口);未收敛分支见下,不给推荐。
    if (converged && cap) {
      lines.push(`  1. 若对结论有疑虑,加 1~2 轮重开一局(轮数给 ${n + 2} 左右),看一致是提前出现还是再次压线——两次都压线,说明这个问题本来就需要这么多轮。`)
      lines.push(`  2. 按结论推进前,先补齐成果地图「缺口」节里标缺失的项再动手。`)
    } else {
      lines.push(`  1. 按结论推进;先补齐成果地图「缺口」节里标缺失的项再动手。`)
      lines.push(`  2. 结论里的置信度低项,落地前用一次实测或文档核对收口。`)
    }
  } else {
    // 未收敛:不推荐,只给"怎么把分歧谈清楚"的动作,不许"按结论推进"。
    lines.push(`  1. 把上面的未决清单逐条落成待办,查清后再重开一局,别在措辞上继续磨。`)
    lines.push(`  2. 若分歧其实来自目标不同,先定判据(谁的收益优先)再辩,能一轮收敛。`)
  }
  lines.push(`  风险:结论只在本轮参与论证的范围内成立;会话背景之外的约束未参与论证。`)
  return lines.join('\n')
}

/**
 * 制图员输入清洗:去掉 host 协议行,只留论证。
 * 制图员看到运行日志(`agree=/answer=/待决清单=/MODEL:`)就会总结过程;它要读的是论证,不是机器信号。
 * answer= 保留但标成立场(`[立场] …`):分歧节"各自最后站哪"还要用它。
 * 引用审计用的【引R…】标记不在这里动:那是正文里的引用,审计和阅读都要。
 */
export function renderTranscriptForSynthesizer(entries: TranscriptEntry[]): string {
  const cleaned = entries.map((e) => {
    const kept: string[] = []
    for (const raw of e.text.split('\n')) {
      const line = raw.trim()
      if (line === '') continue
      if (/^(agree|待决清单)\s*[=:：]/.test(line)) continue
      if (/^MODEL:/i.test(line)) continue
      // 【引R{轮}】…【/引】是正文引用标记,拆成普通引号,阅读不丢信息。
      const m = line.match(/^answer\s*[=:：]\s*(.*)$/i)
      if (m) {
        const ans = (m[1] ?? '').trim()
        if (ans !== '') kept.push(`[立场] ${ans}`)
        continue
      }
      kept.push(raw)
    }
    return `[R${e.round} #${e.seq} ${e.role}] ${kept.join('\n')}`
  })
  return cleaned.join('\n\n')
}

/** transcript 拼装(供制图员输入)。 */
export function renderTranscript(entries: TranscriptEntry[]): string {
  return entries.map((e) => `[R${e.round} #${e.seq} ${e.role}] ${e.text}`).join('\n\n')
}
