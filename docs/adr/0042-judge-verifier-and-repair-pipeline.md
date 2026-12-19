---
kind: adr
status: accepted
date: 2026-12-19
---

# ADR-0042：Judge/Verifier 拆分与修复-降级管线

## 背景

`runHostDebate` 当前同时承担取题、开题、交锋、停机、制图、镜像、落盘与清扫；synthesizer 失败会 fallback，但出现过 `id undefined` 空值穿透、重复 `## 决策摘要`、未覆盖列表脏拼接、成果地图缺失等“兜底不干净”问题。审计指标也主要用于展示，不驱动流程。

## 决策

把执行面拆为**固定 stage 管线 + 规则优先 judge + 可选 verifier + 结构化降级**。

1. **Stage 管线**（同一接口，single/resident/oneShot 仅作执行策略）
   - `resolve -> frame -> argue(i) -> judge -> synth -> publish`；每步纯输入输出、可单测、可回放。
   - `index.ts` 只做编排与副作用（镜像/持久化/清扫），不承载判定逻辑。
2. **Judge（规则优先）**
   - 输入：本轮结构化产物 + 审计指标 + 账本状态；输出：`continue|repair|evidence_round|synthesize|stop(reason)`。
   - 规则判门，模型最多做“补证问题/修复建议”生成，不得直接宣告收敛。
3. **Verifier（可选角色，默认开在 evidence_round）**
   - 只核验 claim 的证据口径/来源/指针/时间窗口，不参与立场；产出 `verified/unverifiable/missing` 及原因。
4. **Repair-then-degrade**
   - schema/关键字段失败：一次 repair 重试；仍失败标记并降级。
   - synthesizer 失败：repair 一次；再失败产出**结构完整但内容可少**的 fallback（结论类型、分歧、缺口、下一步四块齐全，缺失显式 `unknown/缺失`，无重复标题/脏拼接）。
   - 所有外部/模型返回做 null-safe 归一化，禁止原始异常穿透为用户文案。
5. **错误分级与诊断**
   - `retriable`（瞬时/协议可修复）、`degradable`（制图失败）、`fatal`（配置/权限/取消）。
   - 记录 `error_code/stage/attempt/repair_attempted`；UI 给下一步动作（重试/新开/补配置）。

## 后果

- 正面：分支漂移减少；制图失败不再破坏产物结构；问题可定位到 stage。
- 代价：重构 `runHostDebate` 的工作量大；需要补 stage 级测试与回放夹具。
- 不做：不引入多 judge 投票仲裁（先规则优先）；不在本 ADR 内绑定具体模型。

## 验收

- 现有 single/resident/oneShot 三策略在同一 stage 接口下通过同一组契约测试。
- 注入 synthesizer 空值/缺字段故障：最终文档结构完整、无重复标题、含 `error_code`，局状态可诊断。
- 任一 stage 失败都能在记录中定位到 `stage+error_code+attempt`。
