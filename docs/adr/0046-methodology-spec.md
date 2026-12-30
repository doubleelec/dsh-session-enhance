# ADR-0046: 方法论规格一等公民（MethodologySpec）

- 状态：accepted
- 日期：2026-12-30
- 相关：ADR-0045、`docs/efforts/scripted-debate-architecture/spec.md`

## 背景

ADR-0045 把通用决策五问写进了建构者开题、建构者交锋、挑战者、制图员四处 prompt 拼接里。内容层面有效，但架构上把「怎么辩论」与「怎么计分/停机/落盘」焊在一起：无法按局关闭或替换方法论，无法做「无骨架 vs 五问清单」的同题对照，也容易在四处重复改文案。分层目标见 `docs/efforts/scripted-debate-architecture/spec.md` 的 L3。

## 决策

在 `src/debate/methodology.ts` 定义 `MethodologySpec`（`id` / `version` / `label` / `baseline(questionType)` / `challenge()` / `synth()`）与注册表 `METHODOLOGIES`、`isMethodologyId`、`resolveMethodology`：

- `none`（v0）：三段钩子均返回空串，prompt 不注入任何通用骨架，作为对照基线；
- `munger-v1`（v1）：ADR-0045 的通用决策五问，逐字等价迁移，为缺省值。

四个 prompt 组装函数末位新增可选 `methodology: MethodologySpec = resolveMethodology()`，仅在钩子非空时插入对应块；其余协议、三段结构、停机门、落盘与 UI 全部不动。`DebateConfig.methodology?: MethodologyId` 经 `normalizeConfig` 校验并记录进持久化 `config`（老记录缺字段按 `munger-v1` 解析，向后兼容），全部 6 个 step 入口按 `resolveMethodology(session.config.methodology)` 统一渲染；同时去掉 `buildChallengerPrompt` 里重复注入两次的 `MUNGER_CHALLENGE_BLOCK`。

## 后果

- 纯重构 + 可切换：现有默认行为与 `munger-v1` 逐字一致，同题同模型可跑 `none` 对照；方法论版本随局记录，可回放、可审计。
- L1/L2（三角色、轮次、停机门、协议、镜像、落盘）零改动；L4 `lenses.ts` 领域视角不变。
-  agenda 驱动（`agenda-v1`）与 `rounds[].methodologyAudit` 观测指标仍属后续工作，不在此 ADR 落地。
