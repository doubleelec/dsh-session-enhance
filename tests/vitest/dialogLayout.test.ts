import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { anchorMiniToComposer, canCloseDebatePanel, clampDialogHeight, clampDialogWidth, clampStoredHeight, clampStoredWidth, clearDebateOwnerSid, clearDebateSessionId, getDebateMinimized, getDebateOwnerSid, getDebateSessionId, isDebateOwner, isDismissedDebateSession, loadManualHeight, loadManualWidth, saveManualHeight, saveManualWidth, setDebateMinimized, setDebateOwnerSid, setDebateSessionId } from '../../src/client/dialogLayout'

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
    expect(jsx).toContain("api<{ ok: boolean; id?: string | null; parentSid?: string | null; status?: string | null }>('active', { sid: currentSid })")
    expect(jsx).toContain("api<{ ok: boolean; id?: string | null }>('active', { sid: ownerSid })")
    expect(jsx).toContain("getDebateSessionId(ownerSid)")
    expect(jsx).toContain('void follow(restoredActiveId, !getDebateMinimized(ownerSid))')
    expect(host).toContain("path: '/dsh-session-enhance/api/active'")
    expect(host).toContain('acquireMirrorParent(')
    expect(host).toContain('ss?.get?.(sid)')
    expect(host).toContain('mirror(mirrorParent, session')
  })

  it('scopes the debate bubble to the owning session and keeps it until manual close', () => {
    const jsx = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')
    const host = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8')
    // 根常驻:只渲染归属当前会话的那一个,切会话时气泡不在新会话显示。
    expect(jsx).toContain('const ownerSid = getDebateOwnerSid()')
    expect(jsx).toContain('const visible = open && ownerSid !== \'\' && (currentSid === \'\' || ownerSid === currentSid)')
    expect(jsx).toContain('{visible && <DebateDialog key={ownerSid} onClose={() => closePanel(ownerSid)} useSessions={props.useSessions} ownerSid={ownerSid} />}')
    expect(jsx).toContain("api<{ ok: boolean; sessions?: typeof history }>('history', { sid: ownerSid })")
    // 开面板按当前会话归属,气泡 ✕ / 面板 ✕ 走 closePanel(清归属,不自动替换)。
    expect(jsx).toContain('openPanel = (sid: string) => setPanelOpen(sid)')
    expect(jsx).toContain('const closePanel = (sid?: string): void => { clearDebateOwnerSid(sid); notifyOpen() }')
    // host:建单即记 parentSid,/active 按 sid 过滤并回 parentSid。
    expect(host).toContain("session.parentSid = typeof body.sid === 'string' && body.sid.trim() !== '' ? body.sid.trim() : null")
    expect(host).toContain('.filter((s) => sid === \'\' || s.parentSid === sid)')
    expect(jsx).toContain("setPanelOpen(sid)")
    expect(jsx).toContain("setDebateSessionId(sid, r.id)")
    expect(host).toContain("path: '/dsh-session-enhance/api/history'")
    expect(host).toContain('parentSid: active?.parentSid ?? null')
    // 结束态:轮询终态只收起为气泡,不自动关闭;关闭走手工 ✕ 清归属。
    expect(jsx).toContain("setMinimized(true)")
    expect(jsx).not.toContain('setPanelOpen(false)')
    // 被手工关闭后归属清除,轮询停止(setDismissed 路径)。
    expect(jsx).toContain('isDebateOwner(ownerSid)')
    expect(jsx).toContain("if (!isDebateOwner(ownerSid) && activeSid() !== '' && activeSid() !== ownerSid)")
    // 窗口态按会话记忆:切走再切回不把气泡重开成对话框。
    expect(jsx).toContain('const [minimized, setMinimizedState] = useState(() => getDebateMinimized(props.ownerSid))')
    expect(jsx).toContain('setDebateMinimized(props.ownerSid, v)')
    expect(jsx).not.toContain('if (dismissed) return null')
    expect(jsx).toContain('clearDebateSessionId(ownerSid)')
    expect(jsx).toContain('setDebateSessionId(ownerSid, sid)')
    // 会话 id 订阅保证切会话/刷新后 visible 与根级恢复用的是实时 sid。
    expect(jsx).toContain('const setCurrentSid = (sid: string): void =>')
    expect(jsx).toContain('useEffect(() => subscribeSid(setSidTick), [])')
    expect(jsx).toContain('const currentSid = useRetainedSid(props.useSessions) || activeSid()')
    // 已手工关闭的局不得借 /api/active 自动复活。
    expect(jsx).toContain('isDismissedDebateSession(ownerSid, r.id)')
    expect(jsx).toContain('isDismissedDebateSession(sid, r.id)')
    // host /active 返回该会话最近一局(运行中优先,否则最近结束局),带回 status。
    expect(host).toContain('.sort((a, b) => b.updatedAt - a.updatedAt)')
    expect(host).toContain('scoped.find((s) => s.status === \'running\') ?? scoped[0] ?? null')
    expect(host).toContain('status: active?.status ?? null')
  })

  it('persists finished debate session + bubble state and prevents manual-close resurrection', () => {
    const store = new Map<string, string>()
    const fakeWindow = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
        removeItem: (k: string) => { store.delete(k) },
      },
    }
    ;(globalThis as { window?: unknown }).window = fakeWindow
    try {
      clearDebateOwnerSid('sid-persist')
      setDebateOwnerSid('sid-persist')
      setDebateSessionId('sid-persist', 'debate-1')
      setDebateMinimized('sid-persist', true)
      expect(getDebateSessionId('sid-persist')).toBe('debate-1')
      expect(getDebateMinimized('sid-persist')).toBe(true)
      expect(JSON.parse(store.get('dshe.debate.ui.v1.sid-persist') ?? '{}'))
        .toEqual({ sessionId: 'debate-1', minimized: true })
      // 手工 ✕ 关闭:归属与气泡态清除,记录 dismissed,切会话/刷新不复活。
      clearDebateOwnerSid('sid-persist')
      expect(getDebateOwnerSid()).toBe('')
      expect(getDebateSessionId('sid-persist')).toBe(null)
      expect(getDebateMinimized('sid-persist')).toBe(false)
      expect(isDismissedDebateSession('sid-persist', 'debate-1')).toBe(true)
      expect(JSON.parse(store.get('dshe.debate.ui.v1.sid-persist') ?? '{}').dismissedSessionId).toBe('debate-1')
      // 同会话开新辩论:清旧绑定(旧局 dismissed 仍保留,开局失败也不复活),新局不再视为已关闭。
      clearDebateSessionId('sid-persist')
      expect(getDebateSessionId('sid-persist')).toBe(null)
      expect(isDismissedDebateSession('sid-persist', 'debate-1')).toBe(true)
      setDebateSessionId('sid-persist', 'debate-2')
      expect(isDismissedDebateSession('sid-persist', 'debate-2')).toBe(false)
      expect(getDebateSessionId('sid-persist')).toBe('debate-2')
      clearDebateOwnerSid('sid-persist')
    } finally {
      delete (globalThis as { window?: unknown }).window
    }
  })

  it('debate owner sid stores one owner, replaces on new open, and clears only its own', () => {
    clearDebateOwnerSid()
    expect(getDebateOwnerSid()).toBe('')
    expect(isDebateOwner('sid-a')).toBe(false)
    setDebateOwnerSid('sid-a')
    expect(isDebateOwner('sid-a')).toBe(true)
    expect(isDebateOwner('sid-b')).toBe(false)
    // 同会话下次开新辩论:归属不变,气泡被替换(旧面板经 key ���载)。
    setDebateOwnerSid('sid-a')
    expect(getDebateOwnerSid()).toBe('sid-a')
    // 换到别的会话开新辩论:归属被替换,旧会话气泡不再显示。
    setDebateOwnerSid('sid-b')
    expect(getDebateOwnerSid()).toBe('sid-b')
    // 手工 ✕ 关闭只清本会话(带 sid 参数时只清匹配的归属)。
    clearDebateOwnerSid('sid-a')
    expect(getDebateOwnerSid()).toBe('sid-b')
    clearDebateOwnerSid('sid-b')
    expect(getDebateOwnerSid()).toBe('')
    clearDebateOwnerSid()
  })

  it('remembers bubble vs dialog per session across session switches', () => {
    clearDebateOwnerSid('sid-a')
    clearDebateOwnerSid('sid-b')
    expect(getDebateMinimized('sid-a')).toBe(false)
    setDebateOwnerSid('sid-a')
    setDebateMinimized('sid-a', true) // 结束态气泡 / 建单即气泡
    // 切到 B 会话:A 的窗口态不变,B 是独立会话,默认对话框
    setDebateOwnerSid('sid-b')
    expect(getDebateMinimized('sid-a')).toBe(true)
    expect(getDebateMinimized('sid-b')).toBe(false)
    // 切回 A:仍是气泡,不会变对话框
    setDebateOwnerSid('sid-a')
    expect(getDebateMinimized('sid-a')).toBe(true)
    // 手工 ✕ 关闭 A:清归属与窗口态;下次同会话开新辩论回归默认对话框
    clearDebateOwnerSid('sid-a')
    expect(getDebateOwnerSid()).toBe('')
    expect(getDebateMinimized('sid-a')).toBe(false)
    clearDebateOwnerSid('sid-b')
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
    // 用户显式点开查看结果时,终态不强行收回对话框。
    expect(poll).toContain('if (keepExpandedRef.current)')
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
