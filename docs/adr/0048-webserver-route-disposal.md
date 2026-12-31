# ADR-0048: WebServer 路由注册绑定 fiber 生命周期

- 状态：accepted
- 日期：2026-12-31
- 相关：`src/index.ts` (`apply`)、`@doubleelec/dsh-file-pop` 同类修复、`tests/vitest/route-lifecycle.test.ts`

## 背景

DSH Desktop `0.4.0-rc.2` 上禁用再启用 `@doubleelec/dsh-session-enhance` 报：
`webserver: duplicate exact route "/dsh-session-enhance/api/start"`。

`WebServer` 是共享服务（`include:webserver` 持有），不随插件 fiber 销毁；`ctx.webServer.register(route)` 返回 disposer，但本插件原先直接 `for (const route of routes) ctx.webServer.register(route)`，丢弃了 disposer。插件关闭时 HMR 只 dispose 插件 fiber，23 条路由残留在共享 `WebServer.exact` 表中；再次启用第一条即撞车，插件 fiber 进入 `failed`，只能重启整个 Host 恢复。

## 决策

按同作者 `@doubleelec/dsh-file-pop@0.17.1` 的写法，把整段路由注册包进 `ctx.effect`：

1. 收集每条 `ctx.webServer.register(route)` 返回的 disposer；
2. 注册中途抛错时立即回滚已注册的 disposer，再抛出原错误（不留半套路由）；
3. effect 返回的清理函数在 fiber dispose 时逐条删除路由。

`tools.register` 已由 `dsh-tools` 内部通过 `layers.effect(this.ctx, ...)` 绑定 fiber，无需重复处理。

## 后果

- 关闭/再启用插件不再撞重复路由；注册失败也不留半套路由。
- 回归测试 `tests/vitest/route-lifecycle.test.ts` 用共享 `exact` 表覆盖「启用→关闭→再启用」与「第 5 条注册失败→回滚→重试成功」，`task-routes.test.ts` 的 fake ctx 同步改为返回 disposer 并执行 `effect`。
- 附带依赖建议：`devDependencies` 中 `@deepseek-ai/dsh-host-webserver` 等仍指向 `^0.1.1-rc.2`，与当前运行 `0.4.0-rc.2` 不一致；本次 API 契约相同，故不阻塞修复，后续单独对齐。
