---
kind: adr
status: accepted
date: 2026-12-19
---

# ADR-0040：结构化轮次产物合约与修复重试

## 背景

现状（v8 协议，`debate.ts` + `index.ts`）是“prompt 约定 + Markdown/正则解析 + 宽容回退”：

- 建构/挑战/制图产出自由文本，宿主用 `parseAgree` / `parseAnswer` / `parsePendingItems` / `detectNewInfo` / `splitSections` 等正则抽取控制信号。
- 缺段只记 `malformedSides`（审计，不 gate）；停机/账本/镜像依赖模型自报字段。
- `B11`（真实运行不可见）与 `B8/B9/B20/B21/B22/B23` 表明：文本越长、约束越多，守约漂移越难被机械兜住。

这使停机、缺口账本、证据审计都建立在脆弱信号上；一轮“格式坏但内容好”只能被动记账，不能修复。

## 决策

采用**结构化轮次产物合约**，Markdown 仅作为渲染投影，不再作为控制面真源。

1. **轮次产物分层**
   - `control`（机器读）：`role/round/main_question/criterion/value_judgment/answer/agree/pending[]/concessions[]/claims[]/evidence[]/confidence_basis`。
   - `render`（人读）：`summary/detail/changes` 三段文本（由 control + 正文生成或校验一致）。
   - 宿主判定、账本、审计、停机只读 `control`。
2. **强 schema + 有界修复**
   - 每个角色输出先做 schema 校验（字段存在、类型、枚举、引用 id 可解）。
   - 校验失败：发起一次“格式修复重试”（只修格式/补字段，不改立场）；仍失败则记 `malformed` 并按策略降级（不得假装收敛）。
3. **稳定标识**
   - `claim/pending/evidence` 使用稳定 `id`；`pending` 带 `priority` 与 `close_condition`；concession 引用 `pending_id/claim_id`。
   - 未决存活、关闭率、分歧地图基于 id 计算，不再依赖字符串相似度兜底。
4. **证据最小字段（通用）**
   - 关键数字/事实类 claim 的 evidence 至少包含 `source|pointer`、`date_or_window`、`metric_or_scope`、`status(verified/unverified/missing)`；缺失即 `unverifiable`，不可作为收敛依据。
5. **协议演进**
   - `STOP_PROTOCOL_VERSION` 升级（v8 -> v9）并在轮记录中落盘 `schema_version`；旧局按旧解析器回放，新局走新合约。

## 后果

- 正面：停机/账本/审计从正则猜测变为可验证数据；格式错误可自动修复；回放与评测可做字段级断言。
- 代价：prompt 与解析器复杂度上升；需要迁移测试基线与落盘字段；模型偶发不遵守 schema 时会多一次重试成本。
- 不做：不引入外部数据库/服务；不把 Markdown 完全废弃（保留为人读投影与落盘正文）。

## 验收

- 解析失败可触发一次修复重试，且结果可审计（`repair_attempted/repair_succeeded`）。
- 收敛/停机判定不再读取自由文本中的 `agree=/answer=` 行。
- 旧局（v7 及以前）仍可读取与渲染；新局记录含 `schema_version`。
