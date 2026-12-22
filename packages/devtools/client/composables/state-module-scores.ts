export type ModuleStatus = 'optimal' | 'stable' | 'degraded' | 'critical'

// Version-specific score from nuxt.care /api/v1/score?slim=true
export interface VersionScoreSlim {
  name: string
  npm: string
  version: string
  latestVersion: string
  isLatest: boolean
  score: number
  latestScore: number | null
  status: ModuleStatus
  latestStatus: ModuleStatus | null
  recommendation: 'upgrade' | 'ok' | 'avoid'
  deprecated: boolean
  vulnCount: number
  hasTests: boolean
  hasTypes: boolean
  daysSincePublish: number | null
  ciPassing: boolean | null
}

// nuxt.care color schema
export const statusColors: Record<ModuleStatus, string> = {
  optimal: '#22c55e',
  stable: '#84cc16',
  degraded: '#eab308',
  critical: '#ef4444',
}

export function formatAge(days: number | null | undefined): string {
  if (days == null)
    return '?'
  if (days < 30)
    return `${days}d ago`
  if (days < 365)
    return `${Math.floor(days / 30)}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

export function getAgeColor(days: number | null | undefined): string {
  if (days == null)
    return ''
  if (days < 90)
    return 'text-green-500'
  if (days < 365)
    return 'text-yellow-500'
  return 'text-red-400'
}

interface InFlightEntry {
  controller: AbortController
  subscribers: number
  promise: Promise<VersionScoreSlim | null>
}

const API_BASE = 'https://nuxt.care/api/v1'
const scoreCache = new Map<string, VersionScoreSlim | null>()
const inFlight = new Map<string, InFlightEntry>()

function getCacheKey(npm: string, version: string) {
  return `${npm}@${version}`
}

export function getCachedModuleScore(npm: string, version = 'latest'): VersionScoreSlim | null | undefined {
  return scoreCache.get(getCacheKey(npm, version))
}

export function clearModuleScoreCache() {
  for (const entry of inFlight.values())
    entry.controller.abort()
  inFlight.clear()
  scoreCache.clear()
}

export async function fetchModuleScore(
  npm: string,
  version = 'latest',
  signal?: AbortSignal,
): Promise<VersionScoreSlim | null> {
  const key = getCacheKey(npm, version)
  if (scoreCache.has(key))
    return scoreCache.get(key) ?? null
  if (signal?.aborted)
    return null

  let entry = inFlight.get(key)
  if (!entry) {
    const controller = new AbortController()
    const promise = (async (): Promise<VersionScoreSlim | null> => {
      try {
        const params = new URLSearchParams({
          package: npm,
          version,
          slim: 'true',
        })
        const res = await fetch(`${API_BASE}/score?${params}`, {
          signal: controller.signal,
        })
        if (!res.ok) {
          scoreCache.set(key, null)
          return null
        }
        const data = await res.json() as VersionScoreSlim
        if (typeof data?.score !== 'number') {
          scoreCache.set(key, null)
          return null
        }
        scoreCache.set(key, data)
        return data
      }
      catch {
        if (!controller.signal.aborted)
          scoreCache.set(key, null)
        return null
      }
      finally {
        inFlight.delete(key)
      }
    })()

    entry = { controller, subscribers: 0, promise }
    inFlight.set(key, entry)
  }

  entry.subscribers++
  const onAbort = () => {
    entry.subscribers--
    if (entry.subscribers <= 0)
      entry.controller.abort()
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const result = await entry.promise
    return signal?.aborted ? null : result
  }
  finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
