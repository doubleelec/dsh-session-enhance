---
kind: adr
status: accepted
date: 2026-12-19
---

# ADR-0041：分阶段停机与门控收敛

## 背景

现状停机（ADR-0014，`isSaturated/roundConverged/pendingStalled`）以“双方自报 agree + 答案归一化一致 / 无新增 / 清单停滞 / 跑满”为准。实战暴露：

- 1 轮也可能“共识收敛”（本次 ETF 局），但关键缺口未闭环，属于口头让步。
- `detectNewInfo` 仍是启发式；未决清单依赖模型守约；缺口/证据审计不参与停机。
- `convergedAtCap` 只能修饰说法，不能防止过早收敛。

## 决策

将停机从“信号触发”改为**分阶段状态机 + 门控收敛**（规则优先，模型只产出候选判断）。

1. **阶段**：`framing -> dispute -> evidence -> convergence_check -> synth`。阶段推进由结构化字段完整度驱动（framing/未决/证据状态），不是轮次计数。
2. **硬门槛**
   - `min_rounds >= 2` 才允许 `converged` / `saturated`（首轮最多 `framework_aligned`）。
   - 收敛门：双方 `agree` + 规范化答案一致 + 高优先级 `pending=0` + 关键 claim 均为 `verified|bounded-unverifiable(显式声明)` + 审计阈值达标 + 连续 1 轮无实质新增。
   - 未达门但不再推进：标 `framework_aligned_pending_verification`（框架收敛待验证），不写“共识收敛”。
3. **停机类型细分**（替代单一 convergence 语义）
   - `converged`（通过收敛门）、`framework_aligned`（框架一致待验证）、`evidence_insufficient`（审计/证据门不过线）、`saturated`（真实停滞）、`budget_exhausted`（跑满/超时预算）、`manual_stop`。
4. **审计接入控制**
   - 引用命中率、可核验出处率、幻觉指针率、缺段率、未决关闭率进入 judge；低于阈值触发“补证/澄清”子轮，持续不过线转 `evidence_insufficient`。
5. **可配置但有安全下限**
   - `min_rounds/max_rounds/审计阈值` 可配；系统强制 `min_rounds>=2`，不得配置为“首轮可收敛”。

## 后果

- 正面：杜绝“1 轮口头让步即收敛”；停机原因可解释、可回放；证据不足与真正共识可区分。
- 代价：轮次与 token 成本上升；需要定义默认阈值与题型差异（选型/评审/权衡/因果）。
- 兼容：保留 `maxRounds` 作为预算上限；旧局 `stopReason` 映射为新枚举的兼容值。

## 验收

- 构造“首轮双方 agree 但 pending 未清”用例：结果为 `framework_aligned`，不得 `converged`。
- 构造“审计不过线”用例：进入补证分支或 `evidence_insufficient`，不进入 `converged`。
- UI/报告/镜像展示停机类型与未通过门的原因。
