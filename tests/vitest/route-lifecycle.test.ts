import { describe, expect, it } from 'vitest'
import pluginDefault from '../../src/index'

const { apply } = pluginDefault as unknown as { apply(ctx: never): void }

interface Route {
  kind: string
  path: string
  handler?: unknown
}
type Disposer = () => void

/**
 * 模拟共享 WebServer + Cordis fiber effect 生命周期:
 * exact 表跨插件启停存活,effect 返回的 disposer 在 fiber dispose 时才执行。
 */
function makeCtx(exact: Map<string, Route>, failAt?: number): { ctx: never; dispose(): void } {
  let registered = 0
  const effects: Disposer[] = []
  const ctx = {
    get(): unknown { return undefined },
    webServer: {
      register(route: Route): Disposer {
        if (exact.has(route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`)
        registered += 1
        if (failAt !== undefined && registered === failAt) throw new Error('injected registration failure')
        exact.set(route.path, route)
        return () => { exact.delete(route.path) }
      },
    },
    tools: { register(): void {} },
    logger: { info(): void {}, warn(): void {}, error(): void {} },
    effect(fn: () => Disposer | void): void {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
    },
  }
  return {
    ctx: ctx as never,
    dispose(): void {
      for (const dispose of effects.splice(0)) dispose()
    },
  }
}

describe('webServer route lifecycle (ADR-0048)', () => {
  it('启用 → 关闭 → 再启用不撞 duplicate exact route,且路由数不增长', () => {
    const sharedExact = new Map<string, Route>()
    const first = makeCtx(sharedExact)
    apply(first.ctx)
    const count = sharedExact.size
    expect(count).toBeGreaterThan(20)
    expect(sharedExact.has('/dsh-session-enhance/api/start')).toBe(true)

    first.dispose()
    expect(sharedExact.size).toBe(0)

    const second = makeCtx(sharedExact)
    expect(() => apply(second.ctx)).not.toThrow()
    expect(sharedExact.size).toBe(count)
    second.dispose()
    expect(sharedExact.size).toBe(0)
  })

  it('注册中途失败时回滚已注册路由,不留半套', () => {
    const sharedExact = new Map<string, Route>()
    const ctx = makeCtx(sharedExact, 5)
    expect(() => apply(ctx.ctx)).toThrow('injected registration failure')
    expect(sharedExact.size).toBe(0)

    // 回滚后再次启用成功。
    const retry = makeCtx(sharedExact)
    expect(() => apply(retry.ctx)).not.toThrow()
    expect(sharedExact.has('/dsh-session-enhance/api/start')).toBe(true)
  })
})
