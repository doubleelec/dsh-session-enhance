import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { anchorMiniToComposer, canCloseDebatePanel, clampDialogHeight, clampDialogWidth, clampStoredHeight, clampStoredWidth, loadManualHeight, loadManualWidth, saveManualHeight, saveManualWidth } from '../../src/client/dialogLayout'

describe('refine row layout', () => {
  it('lays out the refine button and its hint independently of .dshe-btnrow', () => {
    // 优化行位于论题 .dshe-field 内,不在 .dshe-btnrow 内;若 flex/gap 挂在
    // .dshe-btnrow .dshe-refine-row 上就完全不生效,按钮与说明文字会贴在一起。
    const css = readFileSync(new URL('../../src/client/panel.module.css', import.meta.url), 'utf8')
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const rowIndex = jsx.indexOf('C(\'dshe-refine-row\')')
    expect(rowIndex).toBeGreaterThan(0)
    expect(jsx.slice(0, rowIndex).lastIndexOf('C(\'dshe-field\')')).toBeGreaterThan(jsx.slice(0, rowIndex).lastIndexOf('C(\'dshe-btnrow\')'))
    expect(css).not.toContain('.dshe-btnrow .dshe-refine-row')
    const rule = css.match(/\.dshe-refine-row\s*\{[^}]*\}/)?.[0]
    expect(rule).toBeDefined()
    expect(rule).toContain('display: flex')
    expect(rule).toContain('flex-wrap: wrap')
    expect(rule).toContain('gap:')
  })
})

describe('clampDialogHeight', () => {
  it('rounds and clamps the manual height into range', () => {
    // vh=800,top=48 -> maxH=736
    expect(clampDialogHeight(500.6, 48, 800)).toBe(501)
    expect(clampDialogHeight(10, 48, 800)).toBe(360)
    expect(clampDialogHeight(5000, 48, 800)).toBe(736)
  })
})

describe('manual height storage', () => {
  it('is a safe no-op without window (node env)', () => {
    expect(loadManualHeight()).toBe(null)
    expect(() => saveManualHeight(500)).not.toThrow()
    expect(() => saveManualHeight(null)).not.toThrow()
  })
})

describe('clampDialogWidth', () => {
  it('rounds and clamps the manual width into range', () => {
    expect(clampDialogWidth(400.6, 1280)).toBe(401)
    expect(clampDialogWidth(100, 1280)).toBe(360)
    expect(clampDialogWidth(5000, 1280)).toBe(1248)
  })

  it('never goes below min even when the viewport is tiny', () => {
    expect(clampDialogWidth(200, 300)).toBe(360)
  })
})

describe('manual width storage', () => {
  it('is a safe no-op without window (node env)', () => {
    expect(loadManualWidth()).toBe(null)
    expect(() => saveManualWidth(400)).not.toThrow()
    expect(() => saveManualWidth(null)).not.toThrow()
  })
})

describe('clampStoredHeight/clampStoredWidth', () => {
  it('passes null through (falls back to default size)', () => {
    expect(clampStoredHeight(null, 48, 800)).toBe(null)
    expect(clampStoredWidth(null, 1280)).toBe(null)
  })

  it('clamps a stale oversized value into the current viewport', () => {
    expect(clampStoredHeight(2000, 48, 800)).toBe(736)
    expect(clampStoredWidth(2000, 1280)).toBe(1248)
  })

  it('keeps an in-range stored value intact', () => {
    expect(clampStoredHeight(500, 48, 800)).toBe(500)
    expect(clampStoredWidth(400, 1280)).toBe(400)
  })
})

describe('canCloseDebatePanel', () => {
  it('disables close before start and while running/starting, allows it only after the debate ends', () => {
    for (const s of ['idle', 'running', 'polling']) {
      expect(canCloseDebatePanel(s)).toBe(false)
    }
    for (const s of ['done', 'failed', 'stopped']) {
      expect(canCloseDebatePanel(s)).toBe(true)
    }
  })

  it('gates header X, bubble X and Esc identically, and offers idle Cancel instead', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const mini = jsx.slice(jsx.indexOf('if (minimized)'), jsx.indexOf('const overlayStyle'))
    const header = jsx.slice(jsx.indexOf("className={C('dshe-header')}"), jsx.indexOf("className={C('dshe-body')}"))
    const actions = jsx.slice(jsx.indexOf('<div className={C(\'dshe-actions\')}>'), jsx.indexOf('sessionId !== null && status === \'done\''))
    for (const part of [mini, header]) {
      expect(part).toContain('disabled={!canCloseDebatePanel(status)}')
      expect(part).toContain('props.onClose')
      expect(part).toContain("tr('btn.closeDisabledIdle')")
      expect(part).toContain("tr('btn.closeDisabledRunning')")
    }
    expect(header).toContain('setMinimized(true)')
    expect(actions).toContain("tr('btn.cancel')")
    expect(actions).toContain('cancelIdle')
    expect(jsx).toContain('if (!canCloseDebatePanel(statusRef.current)) return')
  })

  it('clamps the minimized bubble into the viewport on render and on resize', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(jsx).toContain('const visibleMiniPos = miniPos !== null')
    expect(jsx).toContain('window.addEventListener(\'resize\', onResize)')
    expect(jsx).not.toContain('? { left: miniPos.x, top: miniPos.y')
  })

  it('anchors the default bubble above the composer, right-aligned inside its width', () => {
    // composer: left=300, right=1000, top=700; bubble: 160x36; gap=8; rightInset=56
    const pos = anchorMiniToComposer({ left: 300, right: 1000, top: 700, bottom: 760, width: 700, height: 60 }, { width: 160, height: 36 }, 1280, 800)
    expect(pos).toEqual({ x: 776, y: 656 })
    expect(pos.y + 36).toBeLessThan(700)
    expect(pos.x).toBeGreaterThanOrEqual(300)
    expect(pos.x + 160).toBeLessThanOrEqual(1000 - 8 - 56)
    // 窄输入框:整条贴输入框左内边,仍不越界
    const narrow = anchorMiniToComposer({ left: 300, right: 420, top: 700, bottom: 760, width: 120, height: 60 }, { width: 160, height: 36 }, 1280, 800)
    expect(narrow.x).toBe(308)
    // 视口顶部空间不足:钳回可视区
    const high = anchorMiniToComposer({ left: 300, right: 1000, top: 20, bottom: 80, width: 700, height: 60 }, { width: 160, height: 36 }, 1280, 800)
    expect(high.y).toBe(0)
    // 手机窄屏:气泡仍在可视区内、右对齐于输入框之内
    const phone = anchorMiniToComposer({ left: 12, right: 380, top: 700, bottom: 780, width: 368, height: 80 }, { width: 180, height: 36 }, 392, 844)
    expect(phone.x).toBeGreaterThanOrEqual(12)
    expect(phone.x + 180).toBeLessThanOrEqual(380 - 8 - 56)
    expect(phone.y).toBe(656)
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(jsx).toContain("document.querySelector<HTMLElement>('[data-composer-card]')")
    expect(jsx).toContain('anchorMiniToComposer(')
    // 拖拽后的自定义坐标只在本会话内存生效,关闭/换设备后不记忆(无 localStorage 读写)。
    expect(jsx).toContain('const effectiveMiniPos = visibleMiniPos ?? composerAnchor')
    expect(jsx).toContain('setMiniPos({ x: left, y: top })')
    expect(jsx).not.toContain('loadMiniPos(')
    expect(jsx).not.toContain('saveMiniPos(')
    expect(jsx).toContain('removeItem(MINI_POS_KEY)')
    // 窄屏放不下旧拖动坐标时放弃自定义位置,回默认锚点。
    expect(jsx).toContain('return c !== null && c.x === p.x && c.y === p.y ? p : null')
  })

  it('reattaches to a running debate on mount and mirrors via resumed session', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const host = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8')
    expect(jsx).toContain("api<{ ok: boolean; id?: string | null }>('active', {})")
    expect(jsx).toContain('void follow(restoredActiveId)')
    expect(host).toContain("path: '/dsh-session-enhance/api/active'")
    expect(host).toContain('acquireMirrorParent(')
    expect(host).toContain('ss?.get?.(sid)')
    expect(host).toContain('mirror(mirrorParent, session')
  })

  it('disables Start while prompt refinement is in flight', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(jsx).toContain('if (refining) return')
    const startBtn = jsx.slice(jsx.indexOf('onClick={() => { void start() }}'), jsx.indexOf("tr('btn.cancel')"))
    expect(startBtn).toContain('disabled={refining}')
  })

  it('keeps the bubble tooltip to status only, without version breakdown', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(jsx).toContain('const miniTitle = [miniLabel, miniHoldKey ? tr(miniHoldKey) : null].filter(Boolean).join')
    expect(jsx).not.toContain('[miniLabel, miniHoldKey ? tr(miniHoldKey) : null, versionTip]')
  })

  it('offers a single Stop button in running state and keeps records until manual close', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const actions = jsx.slice(jsx.indexOf('<div className={C(\'dshe-actions\')}>'), jsx.indexOf('sessionId !== null && status === \'done\''))
    expect(actions.match(/className=\{C\('dshe-stop'\)\}/g)?.length).toBe(2) // running 1 + ended 收起 1
    expect(actions).not.toContain("tr('btn.interrupt')")
    const stopFn = jsx.slice(jsx.indexOf('const stop = async'), jsx.indexOf('const copyMap ='))
    expect(stopFn).toContain("api<{ ok: boolean; parentStopped?: boolean; parentError?: string | null }>('interrupt'")
    expect(stopFn).toContain("setStatus('stopped')")
    expect(stopFn).not.toContain('props.onClose()')
  })

  it('keeps the result bubble when polling reaches a terminal state', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const poll = jsx.slice(jsx.indexOf('const poll = useCallback'), jsx.indexOf('版本对账取数'))
    expect(poll).toContain("s.status === 'done' || s.status === 'failed' || s.status === 'stopped'")
    expect(poll).toContain('setMinimized(true)')
    expect(poll).not.toContain('setMinimized(false)')
  })

  it('labels the idle state clearly as not started', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(jsx).toContain("'st.idle': '辩论未开始'")
    expect(jsx).toContain("'st.idle': 'Debate not started'")
  })

  it('unifies primary/secondary action buttons across all states', () => {
    const css = readFileSync(new URL('../../src/client/panel.module.css', import.meta.url), 'utf8')
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    expect(css.match(/^\.dshe-start\s*\{/gm)?.length).toBe(1)
    expect(css).toContain('.dshe-start,\n.dshe-stop,\n.dshe-btnrow .dshe-start + .dshe-start {')
    expect(css).toContain('.dshe-start:disabled,\n.dshe-stop:disabled,')
    const actions = jsx.slice(jsx.indexOf('<div className={C(\'dshe-actions\')}>'), jsx.indexOf('sessionId !== null && status === \'done\''))
    expect(actions.match(/className=\{C\('dshe-btnrow'\)\}/g)?.length).toBe(3)
  })
})
