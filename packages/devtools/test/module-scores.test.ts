import type { VersionScoreSlim } from '../client/composables/state-module-scores'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearModuleScoreCache,
  fetchModuleScore,
  formatAge,
  getAgeColor,
  getCachedModuleScore,
} from '../client/composables/state-module-scores'

function createScore(overrides: Partial<VersionScoreSlim> = {}): VersionScoreSlim {
  return {
    name: 'image',
    npm: '@nuxt/image',
    version: '1.8.0',
    latestVersion: '1.9.0',
    isLatest: false,
    score: 85,
    latestScore: 95,
    status: 'optimal',
    latestStatus: 'optimal',
    recommendation: 'upgrade',
    deprecated: false,
    vulnCount: 0,
    hasTests: true,
    hasTypes: true,
    daysSincePublish: 14,
    ciPassing: true,
    ...overrides,
  }
}

describe('state-module-scores', () => {
  afterEach(() => {
    clearModuleScoreCache()
    vi.restoreAllMocks()
  })

  it('caches fetched scores by package and version', async () => {
    const score = createScore()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(score), { status: 200 }),
    )

    expect(getCachedModuleScore('@nuxt/image', '1.8.0')).toBeUndefined()

    const first = await fetchModuleScore('@nuxt/image', '1.8.0')
    const second = await fetchModuleScore('@nuxt/image', '1.8.0')

    expect(first).toEqual(score)
    expect(second).toEqual(score)
    expect(getCachedModuleScore('@nuxt/image', '1.8.0')).toEqual(score)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('deduplicates concurrent in-flight requests and keeps fetching while any subscriber is active', async () => {
    const score = createScore({ version: '1.9.0', isLatest: true })
    let resolveFetch!: (res: Response) => void
    const signals: AbortSignal[] = []

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      if (init?.signal)
        signals.push(init.signal)
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    })

    const controllerA = new AbortController()
    const controllerB = new AbortController()

    const promiseA = fetchModuleScore('@nuxt/image', 'latest', controllerA.signal)
    const promiseB = fetchModuleScore('@nuxt/image', 'latest', controllerB.signal)

    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Aborting one subscriber must not abort the shared request for the other.
    controllerA.abort()
    expect(signals[0]?.aborted).toBe(false)

    resolveFetch(new Response(JSON.stringify(score), { status: 200 }))

    expect(await promiseA).toBeNull()
    expect(await promiseB).toEqual(score)
  })

  it('aborts the underlying request when all subscribers abort and does not cache null', async () => {
    let capturedSignal: AbortSignal | undefined
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })

    const controller = new AbortController()
    const pending = fetchModuleScore('@nuxt/ui', 'latest', controller.signal)
    controller.abort()

    expect(await pending).toBeNull()
    expect(capturedSignal?.aborted).toBe(true)
    expect(getCachedModuleScore('@nuxt/ui', 'latest')).toBeUndefined()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('fails silently on non-OK responses or network errors and caches null', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    expect(await fetchModuleScore('@nuxt/missing', 'latest')).toBeNull()
    expect(getCachedModuleScore('@nuxt/missing', 'latest')).toBeNull()
    expect(await fetchModuleScore('@nuxt/missing', 'latest')).toBeNull()

    expect(await fetchModuleScore('@nuxt/offline', 'latest')).toBeNull()
    expect(getCachedModuleScore('@nuxt/offline', 'latest')).toBeNull()
    expect(await fetchModuleScore('@nuxt/offline', 'latest')).toBeNull()

    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('formats age and age colors including zero days', () => {
    expect(formatAge(null)).toBe('?')
    expect(formatAge(undefined)).toBe('?')
    expect(formatAge(0)).toBe('0d ago')
    expect(formatAge(29)).toBe('29d ago')
    expect(formatAge(30)).toBe('1mo ago')
    expect(formatAge(365)).toBe('1y ago')

    expect(getAgeColor(null)).toBe('')
    expect(getAgeColor(0)).toBe('text-green-500')
    expect(getAgeColor(90)).toBe('text-yellow-500')
    expect(getAgeColor(365)).toBe('text-red-400')
  })
})
