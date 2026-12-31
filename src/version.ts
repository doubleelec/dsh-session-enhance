/**
 * 版本真值(纯函数 + 构建期内联常量,host/client 共用,可单元测试)。
 *
 * 问题背景(实测):面板徽标来自 client bundle,而 `lib/client.js` 是**每次刷新页面**
 * 从磁盘重新取的,`lib/index.js` 却在宿主进程启动时就固定了。于是"改了代码 → 构建 →
 * 刷新页面"这条路上,界面是新的、后台还是旧的,徽标显示 v0.3.0 而实际执行 v0.2.0 的
 * 辩论逻辑——版本号在说谎,而 DSH 没有插件热重载(`dsh plugin` 只是 pnpm 包装)。
 *
 * 解法分两层:
 * 1. `BUILD_VERSION` 由**构建期**从 package.json 内联进两个 bundle,所以每个运行时
 *    报出的都是"我自己这份代码被构建时的版本",而不是磁盘上现在的版本。
 * 2. `assessVersions` 按 DSH 官方口径只比对**本进程实际版本**与**磁盘已装版本**
 *    (`dsh.plugin.json`),与平台 `restart-required` /「Takes effect after a restart」
 *    一致:版本号一致就是健康态(全新安装/同版本重装都不算异常);版本号不同才提示
 *    重启后生效。早期用于本地开发的 bundle mtime 启发式已撤除——npm/pnpm 在另一台
 *    机器解包时文件时间可能晚于宿主启动,会把全新安装误报成"需重启宿主"。
 */
import pkg from '../package.json'

/**
 * 构建期内联的版本号 = 构建这份 bundle 时 package.json 的 `version`。
 * host 与 client 各内联一份:前者代表"本进程加载的辩论逻辑版本",
 * 后者代表"浏览器加载的界面版本"。两者都可能落后于磁盘。
 */
export const BUILD_VERSION: string = pkg.version

/** 版本对账输入(由 host 收集:内联常量 + 磁盘探针 + 进程启动时刻;mtime 仅作审计信息)。 */
export interface VersionFacts {
  /** 本进程内联的版本(实际在跑的 host 代码)。 */
  running: string
  /** 磁盘上 `dsh.plugin.json` 的版本(重启后会生效的版本);读不到为 null。 */
  disk: string | null
  /** `lib/index.js` 的 mtime;读不到为 null(如 vitest 下从源码直跑)。 */
  bundleMtimeMs: number | null
  /** 本进程启动时刻(ms)。 */
  startedAtMs: number
}

/** 版本对账结论。 */
export interface VersionVerdict {
  /** true = 磁盘上的代码比本进程新,当前显示的版本不代表最新代码。 */
  stale: boolean
  /** 人话原因;不 stale 时为 null。 */
  reason: string | null
}

/**
 * 判定"在跑的代码是否落后于磁盘代码"。
 *
 * 只以版本号为准(与 DSH 官方 `restart-required` 语义一致):磁盘已装版本与本进程
 * 内联版本不同才说明装了新版本而宿主尚未重启。全新安装、同版本重装、解包时间晚于
 * 宿主启动都不构成 stale。忘 bump 版本由构建/发布门禁
 * (`vitest version.test.ts` + `scripts/setup.ps1` 内联版本对账)拦截,不再用 mtime 猜。
 */
export function assessVersions(f: VersionFacts): VersionVerdict {
  const versionDiffers = f.disk !== null && f.disk.trim() !== '' && f.disk !== f.running
  if (versionDiffers) {
    return {
      stale: true,
      reason: `已安装 v${f.disk},本进程仍在跑 v${f.running}:重启宿主(或完全退出并重新打开 Desktop)后生效。`,
    }
  }
  return { stale: false, reason: null }
}

/**
 * 界面 bundle 与后台核心是否一致:不一致说明浏览器缓存了旧界面
 * (刷新页面即可修),与"后台要重启"是两回事,提示不能混。
 */
export function isClientStale(clientVersion: string, runningVersion: string): boolean {
  return clientVersion !== runningVersion
}
