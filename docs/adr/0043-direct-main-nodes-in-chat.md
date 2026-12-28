# ADR-0043: 会话区里程碑由 host 直写普通气泡,彻底不依赖模型转发

状态: 已采纳 (v0.15)

## 背景

用户要求开题、各轮小结、终局总结直接显示在会话区,不要折叠。此前经历两轮失败尝试:

1. 去掉 `source.form:'notice'`(v0.14):仍折叠。
2. 让前台占位模型把 `holdRoundTextOf` / `holdReturnTextOf` 当成 assistant 正文复述出来(v0.14.8):前 3 轮偶发成功,第 3 轮后的小结与终局总结经常漏发。

实测证据(2026-12-28, DSH 0.4 客户端 `dsh-client-ui-chat` + 会话 `session.v4.jsonl.zstd`):

- 所有里程碑其实都成功写进了会话事件日志(`surfaceOp:'append'`),`source.kind='plugin:dsh-session-enhance'`。
- 客户端 `messageDefinition` 对 `user/message` 的判据是:只要 `source.kind !== 'user'` 就返回 `kind:'context'` → `ContextInjectionRow`、`useState(false)` 折叠。与 `form` 无关,与是不是插件自有 kind 无关。
- 占位模型侧则受上下文压缩、工具链节奏、20s 收尾竞态影响,第 3 轮后不能稳定把小结发成正文。

## 决策

**主节点与过程行分双通道,里程碑由 host 直接写成不折叠的普通气泡:**

- `mirrorMain()` → `user/message` + `source.kind:'user'` + `surfaceOp:'append'`,id 带 `se-main-` 前缀,文本带 `⚔ 辩论:` 前缀。只用于:开题完成、每轮小结、唯一终局总结(`finalStatement` 带停机原因)、中止/失败说明。
- `mirror()` → 维持 `source.kind:'plugin:dsh-session-enhance'`,UI 折叠为 trace:谁在写、双方摘要、缺段、停机切换、文档路径、详细总结记录。
- `append` 是日志追加,不进 inbox、不开 turn、不唤醒模型,但会进入 surface;因此 `resolveAuto`/`lastUserText` 与 `isMirrorNoise` 用 id 前缀和 `⚔/⏳/📌/📍/✅/🛑/📄/⚠` 前缀跳过镜像行,不把上局小结误认成新辩题。
- 占位模型 `debate_hold_foreground` 退化为纯占位:只循环调 hold 占住 turn(运行态 + 停止按钮),不再复述小结/总结。`holdPromptOf`/`holdRoundTextOf`/`holdReturnTextOf` 只返回状态回执与 waitRound 指引。
- 终局 `schedulePlaceholderClose` 统一一个宏任务收 turn,`HOLD_SETTLEMENT_GRACE_MS = 0`,删掉 `shouldWaitHoldReply` 与"最后一条 assistant 仅调 hold 时不 cancel"的抢跑保护。

## 影响

- 好处:开题/每轮小结/总结与模型行为完全解耦,由确定性 host 代码保证可见、不折叠。
- 代价与补偿:这些泡事件类型仍是 `user/message`(唯一不折叠通道),但 `source` 带插件标记 `x-dsh-session-enhance-milestone:'milestone'`;客户端 `conversation.chat.user.before` 链槽据该标记给所在行打 CSS 类,视觉上对齐 assistant 侧正文(透明气泡、左对齐、正文行高),不改 DSH 渲染器与会话语义。文本带 `⚔ 辩论:` 前缀,与真正用户问题区分。里程碑数量 = 1 + N 轮 + 1终局,过程细节仍折叠,不刷屏。
- DSH 若将来提供"插件自有不折叠且 assistant 侧渲染的 source kind",可把 `mainNodeSourceOf()` 换过去并摘掉客户端对齐链槽,其余不动。
