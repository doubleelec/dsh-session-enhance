# ADR-0047: 版本对账对齐 DSH 官方重启语义

- 状态：accepted
- 日期：2026-12-31
- 相关：`src/version.ts`、`scripts/setup.ps1`、`tests/vitest/version.test.ts`

## 背景

早期为本地开发循环加了 bundle mtime 启发式：`lib/index.js` 的 mtime 晚于宿主进程启动时刻就判 `stale=true`，提示“bundle 在本进程启动后被重新构建过……需重启宿主”。在另一台 Windows 机器上全新安装 npm 包后，解包/链接写入的文件时间晚于宿主启动，于是**全新安装就报版本不匹配**，属于误报。

DSH 官方对插件安装/更新的语义是：安装与运行分开，宿主加载 host 半的时机决定生效；版本对账以「运行版本 vs 已装版本」为准，未生效由平台标为 `restart-required` /「Takes effect after a restart」，重启 `dsh web` 或完全退出并重开 Desktop 即可，并非错误（见 deepseek-harness 的注册表组合包更新说明与官方插件状态指南）。

## 决策

`assessVersions` 只以 `running`（构建期内联 `BUILD_VERSION`）与 `disk`（`dsh.plugin.json` 版本）比对：

- 版本一致 → `stale=false`，不看 `bundleMtimeMs`（全新安装、同版本重装、npm 解包时间晚于启动都不再误报）。
- 版本不同 → `stale=true`，提示按 DSH 官方口径重启宿主后生效。
- `bundleMtimeMs` 与 `startedAtMs` 仍保留在 `/api/version` 的 facts 中供审计，但不参与 stale 判定。
- 「改了代码忘了 bump」的防线由构建/发布门禁承担：`tests/vitest/version.test.ts` 的构建产物内联版本断言 + `scripts/setup.ps1` 的内联版本对账 fail-closed。

## 后果

- 全新安装不再出现假告警；真实升级仍准确提示重启。
- 本地开发改代码不 bump 版本时，需重启宿主才能生效且运行态不再提示 stale——依赖测试门禁而非运行时启发式，符合官方语义。
