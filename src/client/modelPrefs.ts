/**
 * 辩论三角色模型偏好(按 provider/model 存,不存下拉序号:模型清单顺序可能变)。
 * 只记用户显式选过的角色;未改过的角色继续随默认 free-auto。
 */

export const DEBATE_MODEL_PREFS_KEY = 'dshe.debateModels.v1'

export type ModelRoute = { provider: string; model: string }
export type DebateModelPrefs = Partial<Record<'builder' | 'challenger' | 'synthesizer', ModelRoute>>

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

export function loadDebateModelPrefs(key = DEBATE_MODEL_PREFS_KEY): DebateModelPrefs {
  const s = storage()
  if (s === null) return {}
  try {
    const raw = s.getItem(key)
    if (raw == null || raw === '') return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: DebateModelPrefs = {}
    for (const role of ['builder', 'challenger', 'synthesizer'] as const) {
      const v = (parsed as Record<string, unknown>)[role]
      if (v != null && typeof v === 'object') {
        const r = v as Record<string, unknown>
        if (typeof r.provider === 'string' && typeof r.model === 'string') {
          out[role] = { provider: r.provider, model: r.model }
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function saveDebateModelPrefs(prefs: DebateModelPrefs, key = DEBATE_MODEL_PREFS_KEY): void {
  const s = storage()
  if (s === null) return
  try {
    s.setItem(key, JSON.stringify(prefs))
  } catch {
    /* 存储不可用忽略 */
  }
}

/** 按偏好在模型清单里找回下标;找不到(模型下架)回落默认下标。 */
export function indexOfModelOption(
  options: Array<{ provider: string; model: string }>,
  pref: ModelRoute | undefined,
  fallback: number,
): number {
  if (pref === undefined) return fallback
  const i = options.findIndex((o) => o.provider === pref.provider && o.model === pref.model)
  return i >= 0 ? i : fallback
}
