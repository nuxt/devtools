import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useAsyncState } from '../client/composables/utils'

const mocks = vi.hoisted(() => ({
  useAsyncData: vi.fn(),
  useNuxtApp: vi.fn(),
}))

vi.mock('#app/composables/asyncData', () => ({ useAsyncData: mocks.useAsyncData }))
vi.mock('#app/nuxt', () => ({ useNuxtApp: mocks.useNuxtApp }))
vi.mock('#imports', () => ({
  useState: vi.fn(),
}))
vi.mock('../client/composables/client', () => ({
  useClient: vi.fn(),
}))
vi.mock('../client/composables/state', () => ({
  useServerConfig: vi.fn(),
}))

describe('useAsyncState', () => {
  const cachedTabs = [
    {
      name: 'hub-db',
      view: { type: 'launch' },
    },
  ]
  const nuxt = {
    payload: {
      data: { getCustomTabs: cachedTabs },
    },
  }

  beforeEach(() => {
    mocks.useAsyncData.mockReset()
    mocks.useAsyncData.mockReturnValue({
      data: ref(null),
    })
    mocks.useNuxtApp.mockReturnValue(nuxt)
  })

  it('reuses payload data when a consumer mounts or remounts', () => {
    useAsyncState('getCustomTabs', vi.fn())
    const options = mocks.useAsyncData.mock.calls[0]![2]

    expect(options.getCachedData('getCustomTabs', nuxt, { cause: 'initial' })).toBe(cachedTabs)
  })

  it.each(['refresh:hook', 'refresh:manual', 'watch'])('allows fresh data to be fetched for %s', (cause) => {
    useAsyncState('getCustomTabs', vi.fn())
    const options = mocks.useAsyncData.mock.calls[0]![2]

    expect(options.getCachedData('getCustomTabs', nuxt, { cause })).toBeUndefined()
  })
})
