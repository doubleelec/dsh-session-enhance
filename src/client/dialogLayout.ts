/**
 * 辩论窗口尺寸纯函数(无 DOM / 无副作用,可单元测试)。
 *
 * 照抄 explorer 的 popupLayout:手动宽高存 localStorage,双击恢复自动;
 * 渲染时钳制旧值(大显示器存的尺寸在小视口上不溢出)。
 * 差异:辩论框默认更大(要装实况流),下限更高;key 前缀 dshe。
 */

/** 自动/手动高度下限:保底装下标题栏 + 一块实况。 */
export const DIALOG_MIN_H = 360
/** 手动高度 localStorage key。 */
export const DIALOG_MANUAL_H_KEY = 'dshe.dialogH.v1'
/** 默认高度:标题栏 + 配置区 + ~10 行实况。 */
export const DIALOG_DEFAULT_H = 560
/** 手动宽度下限:再窄实况卡片没法看。 */
export const DIALOG_MIN_W = 360
/** 手动宽度 localStorage key。 */
export const DIALOG_MANUAL_W_KEY = 'dshe.dialogW.v1'
/** 默认宽度:沿用旧固定宽度 720。 */
export const DIALOG_DEFAULT_W = 720

/**
 * 手动高度钳制(拖拽中 / 渲染时用,顺手取整)。
 */
export function clampDialogHeight(h: number, top: number, vh: number, minH = DIALOG_MIN_H): number {
  const maxH = Math.max(minH, vh - top - 16)
  return Math.min(Math.max(minH, Math.round(h)), maxH)
}

/**
 * 读手动高度:无存储 / 非法值 / 无 window(node 单测)一律返回 null(回落默认高度)。
 */
export function loadManualHeight(key = DIALOG_MANUAL_H_KEY): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(key)
    if (raw == null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

/**
 * 写手动高度:null 清除(恢复默认);存储不可用时静默忽略。
 */
export function saveManualHeight(h: number | null, key = DIALOG_MANUAL_H_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (h == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(Math.round(h)))
  } catch {
    /* 存储不可用时忽略,默认高度兜底 */
  }
}

/**
 * 手动宽度钳制(拖拽中 / 渲染时用,顺手取整)。
 * @param w - 拖拽目标宽度;右下拉手是右拉变宽(增量为正),与 explorer 左下拉手反号。
 * @param vw - 视口宽度;最大留 16px 边距。
 */
export function clampDialogWidth(w: number, vw: number, minW = DIALOG_MIN_W): number {
  const maxW = Math.max(minW, vw - 32)
  return Math.min(Math.max(minW, Math.round(w)), maxW)
}

/**
 * 读手动宽度:无存储 / 非法值 / 无 window(node 单测)一律返回 null(回落默认宽度)。
 */
export function loadManualWidth(key = DIALOG_MANUAL_W_KEY): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(key)
    if (raw == null || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

/**
 * 写手动宽度:null 清除(恢复默认宽度);存储不可用时静默忽略。
 */
export function saveManualWidth(w: number | null, key = DIALOG_MANUAL_W_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (w == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(Math.round(w)))
  } catch {
    /* 存储不可用时忽略,默认宽度兜底 */
  }
}

/**
 * 渲染时钳制已存的手动高度:localStorage 的旧值可能来自更大的视口,
 * 直接使用会溢出当前窗口。null 保持 null(回落默认高度)。
 */
export function clampStoredHeight(h: number | null, top: number, vh: number): number | null {
  return h == null ? null : clampDialogHeight(h, top, vh)
}

/** 渲染时钳制已存的手动宽度,逻辑同上。 */
export function clampStoredWidth(w: number | null, vw: number): number | null {
  return w == null ? null : clampDialogWidth(w, vw)
}

/** 最小化胶囊位置 localStorage key。 */
export const MINI_POS_KEY = 'dshe.miniPos.v1'

export interface MiniPos { x: number; y: number }

/** 读最小化胶囊位置:无存储/非法值/无 window 一律 null(回落默认右下角)。 */
export function loadMiniPos(key = MINI_POS_KEY): MiniPos | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(key)
    if (raw == null || raw === '') return null
    const v = JSON.parse(raw)
    if (!v || typeof v.x !== 'number' || typeof v.y !== 'number') return null
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null
    return { x: v.x, y: v.y }
  } catch {
    return null
  }
}

/** 写最小化胶囊位置:null 清除(恢复默认);存储不可用时静默忽略。 */
export function saveMiniPos(pos: MiniPos | null, key = MINI_POS_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (pos == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }))
  } catch {
    /* 存储不可用时忽略,默认位置兜底 */
  }
}

/** 渲染时钳制已存的胶囊位置,避免视口变化后溢出。 */
export function clampMiniPos(pos: MiniPos | null, vw: number, vh: number, w: number, h: number): MiniPos | null {
  if (pos == null) return null
  const x = Math.min(Math.max(0, pos.x), Math.max(0, vw - w))
  const y = Math.min(Math.max(0, pos.y), Math.max(0, vh - h))
  return { x, y }
}

export interface RectLike { left: number; top: number; right: number; bottom: number; width?: number; height?: number }

/**
 * 气泡默认落点:会话输入框的右上方——纵向在输入框上方,横向从输入框右端再左收
 * `rightInset`,躲开右端发送/模型等操作按钮,同时整条落在输入框宽度内。
 * 仅当用户没有手动拖过(miniPos=null)时使用;若空间不足则钳回可视区。
 */
export function anchorMiniToComposer(
  composer: RectLike,
  bubble: { width: number; height: number },
  vw: number,
  vh: number,
  gap = 8,
  rightInset = 56,
): MiniPos {
  const right = composer.right - gap - rightInset
  const left = Math.max(composer.left + gap, right - bubble.width)
  const top = composer.top - bubble.height - gap
  return clampMiniPos({ x: left, y: top }, vw, vh, bubble.width, bubble.height) ?? { x: left, y: top }
}

/**
 * ✕ / Esc 一律只表示"关闭面板"(不中断后台辩论),— 才是"收起为胶囊"。
 * 语义固定,不随状态改名;只有辩论已结束(done/failed/stopped)才允许点 ✕ / Esc 关闭:
 * - 辩论未开始时关掉会丢失面板里已写好的辩题草稿 → 禁用,靠显式「取消」退出(并把草稿回写输入框);
 * - 运行/开局中关掉会丢失跟局入口 → 禁用,先「停止 / 停止全部」再关。
 */
export function canCloseDebatePanel(status: string): boolean {
  return status === 'done' || status === 'failed' || status === 'stopped'
}

/**
 * 辩论面板/气泡的会话域归属:同一时刻只保留一个辩论面板,它属于发起会话 `ownerSid`。
 * - 空归属 = 无面板;
 * - 切到别的会话:面板仍挂在原会话,当前会话不显示(但轮询照跑,切回去就能看到进度);
 * - 同会话开新辩论:新面板替换旧面板(旧结果仍可由历史局查看);
 * - 结束态气泡留待用户检查后手工点 ✕ 关闭,关闭只清归属、不中断后台辩论。
 */
let ownerSid = ''
/** 面板窗口态(气泡/对话框)按会话保留:切走再切回不应把已收起的气泡重开成对话框。 */
const ownerMinimized = new Map<string, boolean>()

export function getDebateOwnerSid(): string {
  return ownerSid
}

/** 打开/占有一个辩论面板(同会话重复打开保持不变,换会话开新局则替换归属)。 */
export function setDebateOwnerSid(sid: string): void {
  ownerSid = sid
}

/** 手工关闭面板:仅清归属,不影响后台辩论与持久化记录。 */
export function clearDebateOwnerSid(sid?: string): void {
  const target = sid ?? ownerSid
  if (ownerSid === target) ownerSid = ''
  ownerMinimized.delete(target)
}

/** 当前会话是否应显示辩论面板/气泡。 */
export function isDebateOwner(sid: string): boolean {
  return ownerSid !== '' && ownerSid === sid
}

/** 读该会话保存的窗口态;首次打开(无记录)默认对话框。 */
export function getDebateMinimized(sid: string): boolean {
  return ownerMinimized.get(sid) ?? false
}

/** 记住该会话的窗口态(收起为气泡 / 展开对话框),切会话时只隐藏不重置。 */
export function setDebateMinimized(sid: string, minimized: boolean): void {
  ownerMinimized.set(sid, minimized)
}
