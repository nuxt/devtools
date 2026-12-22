import type { StorageBridgeStorage } from '../src/runtime/nitro/storage-bridge'
import type { NuxtDevtoolsServerContext } from '../src/types'
import { createHooks } from 'hookable'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV, handleStorageBridgeRequest } from '../src/runtime/nitro/storage-bridge'
import { setupStorageRPC } from '../src/server-rpc/storage'

const TOKEN = 'test-token'

// Every spelling unstorage routes to the `root` mount.
const deniedKeys = [
  'root:nuxt.config.ts',
  '/root:nuxt.config.ts',
  ':root:nuxt.config.ts',
  'root/nuxt.config.ts',
  '\\root\\nuxt.config.ts',
]

function createFakeStorage() {
  const data = new Map<string, unknown>([
    ['root:nuxt.config.ts', 'original'],
    ['db:users', 'alice'],
  ])
  return {
    data,
    getKeys: vi.fn(async () => [
      ...data.keys(),
    ]),
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: unknown) => {
      data.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      data.delete(key)
    }),
  } satisfies StorageBridgeStorage & { data: Map<string, unknown> }
}

describe('storage bridge denylist', () => {
  let storage: ReturnType<typeof createFakeStorage>
  beforeEach(() => {
    storage = createFakeStorage()
  })

  const call = (method: any, args: unknown[], token = TOKEN) =>
    handleStorageBridgeRequest(storage, { token, method, args }, TOKEN)

  it('rejects requests without the dev auth token', async () => {
    await expect(call('getItem', ['db:users'], 'wrong')).rejects.toThrow(/token/)
    await expect(handleStorageBridgeRequest(storage, undefined, TOKEN)).rejects.toThrow(/token/)
    expect(storage.getItem).not.toHaveBeenCalled()
  })

  it('reads the expected token from the environment by default', async () => {
    const previous = process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
    try {
      delete process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
      await expect(handleStorageBridgeRequest(storage, {
        token: '',
        method: 'getItem',
        args: ['db:users'],
      })).rejects.toThrow(/token/)
      process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV] = TOKEN
      expect(await handleStorageBridgeRequest(storage, {
        token: TOKEN,
        method: 'getItem',
        args: ['db:users'],
      })).toEqual({ result: 'alice' })
    }
    finally {
      if (previous === undefined)
        delete process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
      else
        process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV] = previous
    }
  })

  it.each(deniedKeys)('refuses to read, write or remove %s', async (key) => {
    await expect(call('getItem', [key])).rejects.toThrow(/not allowed/)
    await expect(call('setItem', [key, 'overwritten'])).rejects.toThrow(/not allowed/)
    await expect(call('removeItem', [key])).rejects.toThrow(/not allowed/)
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()
    expect(storage.data.get('root:nuxt.config.ts')).toBe('original')
  })

  it('lists and serves user mounts only', async () => {
    expect(await call('getKeys', [])).toEqual({
      result: ['db:users'],
    })
    expect(await call('getItem', ['db:users'])).toEqual({ result: 'alice' })
  })
})

describe('storage bridge token', () => {
  it('passes the token through the environment, not generated source', async () => {
    const previous = process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
    delete process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ result: [] }))
    try {
      const hooks = createHooks()
      const rpc = setupStorageRPC({
        nuxt: {
          hook: hooks.hook.bind(hooks),
          options: {
            dev: true,
            devServer: { url: 'http://localhost:3000/' },
          },
        },
      } as unknown as NuxtDevtoolsServerContext)
      const config: { virtual?: Record<string, string> } = {}
      await hooks.callHook('nitro:config', config)
      await hooks.callHook('nitro:init', {
        options: { storage: {}, handlers: [] },
      })

      expect(config.virtual).toBeUndefined()
      const token = process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
      expect(token).toMatch(/^[0-9a-f]{64}$/)

      await rpc.getStorageKeys()
      const body = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string)
      expect(body.token).toBe(token)
    }
    finally {
      fetchSpy.mockRestore()
      if (previous === undefined)
        delete process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV]
      else
        process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV] = previous
    }
  })
})

describe('storage bridge wiring', () => {
  function setup() {
    const hooks = createHooks()
    const rpc = setupStorageRPC({
      nuxt: {
        hook: hooks.hook.bind(hooks),
        options: {
          dev: true,
          devServer: { url: 'http://localhost:3000/' },
        },
      },
    } as unknown as NuxtDevtoolsServerContext)
    const nitro = {
      options: { storage: {}, handlers: [] as Array<Record<string, string>> },
    }
    return { hooks, rpc, nitro }
  }

  it('registers the bridge handler for POST only', async () => {
    const { hooks, nitro } = setup()
    await hooks.callHook('nitro:init', nitro)
    expect(nitro.options.handlers).toEqual([
      expect.objectContaining({ route: '/__nuxt_devtools__/storage', method: 'post' }),
    ])
  })

  it('starts polling for watch events only after the storage tab is used', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ result: [] }))
    try {
      const { hooks, rpc, nitro } = setup()
      await hooks.callHook('nitro:init', nitro)
      await hooks.callHook('ready')
      await vi.advanceTimersByTimeAsync(5000)
      expect(fetchSpy).not.toHaveBeenCalled()

      await rpc.getStorageKeys()
      fetchSpy.mockClear()
      await vi.advanceTimersByTimeAsync(1000)
      expect(JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string).method).toBe('pullWatchEvents')

      await hooks.callHook('close')
      fetchSpy.mockClear()
      await vi.advanceTimersByTimeAsync(5000)
      expect(fetchSpy).not.toHaveBeenCalled()
    }
    finally {
      fetchSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('storage rpc denylist', () => {
  it('never forwards denied keys and hides denied mounts', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const hooks = createHooks()
    const rpc = setupStorageRPC({
      nuxt: {
        hook: hooks.hook.bind(hooks),
        options: {
          dev: true,
          devServer: { url: 'http://localhost:3000/' },
        },
      },
    } as unknown as NuxtDevtoolsServerContext)
    await hooks.callHook('nitro:init', {
      options: {
        storage: {
          root: { driver: 'fs', base: '/project' },
          db: { driver: 'fs', base: '/db' },
        },
        handlers: [],
      },
      logger: {
        warn: () => {},
      },
    })

    expect(Object.keys(await rpc.getStorageMounts())).toEqual(['db'])

    for (const key of deniedKeys) {
      expect(await rpc.getStorageItem(key)).toBeNull()
      await rpc.setStorageItem(key, 'overwritten')
      await rpc.removeStorageItem(key)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})
