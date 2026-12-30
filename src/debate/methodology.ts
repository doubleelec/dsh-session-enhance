/**
 * 通用决策五问(芒格五条通用观念的领域无关落地,见 docs/adr/0045-munger-decision-baseline.md)。
 * 不写任何行业指标:每问只规定「要产出什么」和「验收规则」,适用于投资、选型、评审、因果等任何辩题。
 */
import type { QuestionType } from './lenses'

/**
 * 方法论规格一等公民(ADR-0046):把"怎么辩论"从写死的 prompt 文本里抽出来,
 * 让 L1/L2 的回合计分与协议完全不动,只按 config.methodology 切换 L3 骨架。
 * 缺省 munger-v1 保持现行行为;none 是同题对照用的无骨架基线。
 */
export type MethodologyId = 'none' | 'munger-v1'

export interface MethodologySpec {
  readonly id: MethodologyId
  readonly version: string
  readonly label: string
  /** 建构者开题/交锋轮附加骨架;空串 = 不注入。 */
  baseline(questionType: QuestionType): string
  /** 挑战者附加检查清单;空串 = 不注入。 */
  challenge(): string
  /** 制图员附加核对要求;空串 = 不注入。 */
  synth(): string
}

export const DEFAULT_METHODOLOGY_ID: MethodologyId = 'munger-v1'

/**
 * 按题型列举的学科/原理「示例」,不是必选科目,也不要求逐项照抄。
 * 物理/化学等基础学科以可迁移的原理形态出现(守恒、阈值、反馈、反应条件等),
 * 便于任何领域的辩题借用,而不把具体学科名硬套到不相干的题目上。
 */
export const DISCIPLINE_EXAMPLES: Record<QuestionType, string> = {
  selection: '机制/因果(东西怎么运作)、数字/统计(同口径比较与概率)、成本与激励(谁付代价、谁有动机)、约束与可逆性(退出成本)',
  review: '指标与测量(怎么算达标)、系统/链路(哪里会断)、统计/样本(测了什么没测什么)、制度与责任(谁认领)',
  tradeoff: '经济学(边际收益与机会成本)、心理学(偏好与偏差)、制度/激励(谁承担后果)、时间/复利(短期与长期)',
  causal: '机制/因果(链条是否闭合)、统计/反事实(相关不等于因果、有没有对照)、系统/反馈(延迟与放大)、测量(观测误差)',
}

/** 基础科学可迁移原理示例(物理/化学/生物等,按相关性取用,不强行套用)。 */
export const BASIC_SCIENCE_EXAMPLES = '物理/化学/生物等基础原理可作类比视角,如守恒与收支平衡、阈值/临界点、反馈与放大、惯性/路径依赖、反应条件与催化剂、选择压力与适应——只在与题目相关时借用,并说明借用了哪条原理';

export function mungerBaselineBlock(questionType: QuestionType): string {
  return [
    `通用决策五问(所有题型必过,与领域无关;每问在「## 详细论证」里给出对应产出,缺项标「缺失」不编造):`,
    `① 大问题与硬约束:这道题真正要裁决的**一到两件**具体事是什么(写清到能判定输赢的粒度,不许泛泛而谈)?先定一眼可判的硬前提与直接出局的排除项,再比细节。`,
    `   主矛盾排序:从题面本身推出决定输赢的 2~3 个变量并按重要性排序(不预设任何行业指标),说明为什么它们比其它维度更决定性;`,
    `   本轮先集中回答排名第一的变量,其余明确列为「本局后续轮次」;后续每轮按序推进一个、把已答与待答逐轮累加,禁止用次要维度或定位描述回避第一主变量。`,
    `② 同口径量化:把候选放在同一把尺下比较,以下四行都是必备项,不许用「定位/标签/叙事描述」代替其中任何一行——`,
    `   1) 核心效果:①所裁决的正面结果怎么衡量、能到什么程度(指标由题目决定,如回报/吞吐/疗效/达标率,给同口径数字);`,
    `   2) 全部代价:为得到它要付出什么(显性与隐性成本);`,
    `   3) 风险与失败幅度:可能损失多少、在什么条件下发生;`,
    `   4) 时间尺度与可逆性:多久见效、选错能否回头。`,
    `   每个数字须标口径与出处,不同口径不许混比;任一必备行缺失,必须在结论摘要的「关键缺失」中点名,并说明它如何限制结论强度。`,
    `③ 逆向失败模式:先不问"为何它对",先问"按它做会怎样彻底错/亏/砸":列 2~3 条具体失败路径及触发条件,再回看候选能否避开。`,
    `④ 多学科交叉:至少从 3 个不同视角各给一条独立检验,禁止只用单一视角下结论。以下是**示例**而非硬性科目,按题目相关性自选并说明为何相关:本题可参考 ${DISCIPLINE_EXAMPLES[questionType]};${BASIC_SCIENCE_EXAMPLES}。`,
    `⑤ 多因素共同作用:不要把结果硬归因于单一原因;列出共同起作用的多个因素(至少 2~3 个),说明它们如何叠加、放大或相互抵消,以及哪个因素单独不足以支撑结论。`,
  ].join('\n')
}

export const MUNGER_CHALLENGE_BLOCK = [
  `通用五问必查(对手漏了即列挑战,须引原文与轮次):`,
  `- 裁决的一到两件事是否明确可判?主变量是否按决定性排序、本轮是否先答了第一主变量,还是拿次要维度/细节回避了主矛盾?硬前提/排除项是否漏定?`,
  `- 同口径量化是否混用了不同口径、把「缺失」冒充「已支撑」,或用定位/标签描述顶替了「核心效果」必备行?`,
  `- 逆向失败模式是否避而不谈?触发条件是否具体到可观测?`,
  `- 是否只有单一视角?3 条独立检验是否真来自不同学科/原理(示例非硬性科目)?`,
  `- 是否把结果硬归结为单一原因?是否漏掉共同起作用的其它因素及叠加/抵消关系?`,
].join('\n')

export const MUNGER_SYNTH_BLOCK = [
  `决策摘要里必须能看出「同口径对照结论 + 主要失败模式 + 多因素共同作用」;`,
  `成果地图「视角清单」除各领域 lens 外,须附一行「通用五问核对:①~⑤ 各自已支撑/推断/缺失」与「主变量逐轮累加:第一/第二/第三主变量各自的已答结论与未决项」,`,
  `「缺口」里列出五问中仍未补齐的同口径数据(尤其核心效果行)或失败模式,「分歧」里注明是事实口径不同还是价值排序不同;`,
  `若核心效果/代价/风险任一行缺失,决策摘要必须写明结论因此受限到什么程度,不许把缺数据的维度当作已比较过。`,
].join('\n')

export const METHODOLOGIES: Record<MethodologyId, MethodologySpec> = {
  none: {
    id: 'none',
    version: '0',
    label: '无通用骨架(基线对照)',
    baseline: () => '',
    challenge: () => '',
    synth: () => '',
  },
  'munger-v1': {
    id: 'munger-v1',
    version: '1',
    label: '通用决策五问',
    baseline: mungerBaselineBlock,
    challenge: () => MUNGER_CHALLENGE_BLOCK,
    synth: () => MUNGER_SYNTH_BLOCK,
  },
}

export function isMethodologyId(v: unknown): v is MethodologyId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(METHODOLOGIES, v)
}

/** 老记录缺 config.methodology 时回落到 munger-v1(与重构前逐字一致)。 */
export function resolveMethodology(id?: unknown): MethodologySpec {
  return isMethodologyId(id) ? METHODOLOGIES[id] : METHODOLOGIES[DEFAULT_METHODOLOGY_ID]
}


