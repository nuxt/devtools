import type { StorageBridgeWatchBatch } from '../runtime/nitro/storage-bridge'
import type { NuxtDevtoolsServerContext, ServerFunctions, StorageValue } from '../types'
import type { AnyNitro, AnyStorageMounts } from '../utils/nitro-compat'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { request as httpsRequest } from 'node:https'
import { join } from 'pathe'
import { runtimeDir } from '../dirs'
import { DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV, DEVTOOLS_STORAGE_ROUTE, shouldIgnoreStorageKey } from '../runtime/nitro/storage-bridge'

const WATCH_POLL_INTERVAL = 1000

export function setupStorageRPC(ctx: NuxtDevtoolsServerContext) {
  const { nuxt } = ctx
  const storageMounts: AnyStorageMounts = {}

  let bridgeAvailable = false

  // The bridge token travels to the dev server through the environment, which
  // both Nitro v2 and v3 copy into their dev workers when spawning them. It
  // must never be embedded in generated source: Vite can serve files like
  // `.nuxt/dev/index.mjs` to any client that reaches the dev server.
  if (nuxt.options.dev)
    process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV] ||= randomBytes(32).toString('hex')

  nuxt.hook('nitro:init', (nitro: AnyNitro) => {
    // Taken from https://github.com/unjs/nitro/blob/d83f2b65165d7ba996e7ef129ea99ff5b551dccc/src/storage.ts#L7-L10
    // Waiting for https://github.com/unjs/unstorage/issues/53
    const mounts: AnyStorageMounts = {
      ...nitro.options.storage,
      ...nitro.options.devStorage,
    }

    for (const key of Object.keys(storageMounts))
      delete storageMounts[key]

    for (const name of Object.keys(mounts)) {
      if (shouldIgnoreStorageKey(name))
        continue
      storageMounts[name] = mounts[name]!
    }

    if (!nuxt.options.dev)
      return

    // Neither engine hands the orchestrating process the storage instance the
    // server actually uses: Nitro v3 dropped the `nitro.storage` runtime
    // property entirely, and even on Nitro v2 it is a separate build-process
    // instance, not the one `useStorage()` returns inside the server. Instead
    // of duplicating mounts (and their fs watchers) in this process, register
    // a dev-only handler inside the running server that proxies storage
    // operations to the real runtime instance — this also makes in-memory
    // mounts reflect the live server state. `nitro.meta.majorVersion` tells us
    // which engine (and therefore which runtime import) the handler needs;
    // older nitropack v2 releases predate `meta`, hence the fallback.
    const engine = ((nitro as { meta?: { majorVersion?: number } }).meta?.majorVersion ?? 2) >= 3
      ? 'v3'
      : 'v2'
    ;(nitro.options.handlers as Array<{ route: string, method?: string, handler: string }>).push({
      route: DEVTOOLS_STORAGE_ROUTE,
      method: 'post',
      handler: join(runtimeDir, `nitro/storage-handler-${engine}`),
    })
    bridgeAvailable = true
  })

  async function callBridge<T>(method: string, args: unknown[]): Promise<T> {
    const url = new URL(DEVTOOLS_STORAGE_ROUTE, nuxt.options.devServer.url)
    const body = JSON.stringify({ token: process.env[DEVTOOLS_STORAGE_BRIDGE_TOKEN_ENV], method, args })
    const { status, text } = url.protocol === 'https:' && isLoopbackHost(url.hostname)
      ? await postToLocalHttps(url, body)
      : await postWithFetch(url, body, method)
    if (status < 200 || status >= 300)
      throw new Error(`Storage bridge request "${method}" failed with status ${status}`)
    return (JSON.parse(text) as { result: T }).result
  }

  let watchInstance: string | undefined
  let watchCursor = 0
  let pollTimer: NodeJS.Timeout | undefined
  let polling = false
  let closed = false

  async function pollWatchEvents() {
    if (polling)
      return
    polling = true
    try {
      const batch = await callBridge<StorageBridgeWatchBatch>('pullWatchEvents', [watchInstance, watchCursor])
      const isSameInstance = watchInstance === batch.instance
      watchInstance = batch.instance
      watchCursor = batch.cursor
      if (!isSameInstance)
        return
      for (const { event, key } of batch.events) {
        if (shouldIgnoreStorageKey(key))
          continue
        ctx.devtoolsKit?.rpc.broadcast({
          method: 'callHook',
          args: ['storage:key:update', key, event],
          event: true,
        } as any)
      }
    }
    catch {
      // Dev server not listening yet, or restarting — retry on the next tick.
    }
    finally {
      polling = false
    }
  }

  // Only poll once the Storage tab has asked for something, so sessions that
  // never open it don't hit the dev server every second.
  function ensureWatchPolling() {
    if (!bridgeAvailable || pollTimer || closed)
      return
    pollTimer = setInterval(pollWatchEvents, WATCH_POLL_INTERVAL)
    pollTimer.unref?.()
  }

  nuxt.hook('close', () => {
    closed = true
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  })

  return {
    async getStorageMounts() {
      return storageMounts
    },
    async getStorageKeys(base?: string) {
      if (!bridgeAvailable)
        return []
      ensureWatchPolling()
      try {
        const keys = await callBridge<string[]>('getKeys', [base])
        return keys.filter(key => !shouldIgnoreStorageKey(key))
      }
      catch (err) {
        console.error(`Could not fetch storage keys for ${base}:`, err)
        return []
      }
    },
    async getStorageItem(key: string) {
      if (!bridgeAvailable || shouldIgnoreStorageKey(key))
        return null
      return await callBridge<StorageValue>('getItem', [key])
    },
    async setStorageItem(key: string, value: StorageValue) {
      if (!bridgeAvailable || shouldIgnoreStorageKey(key))
        return
      return await callBridge<void>('setItem', [key, value])
    },
    async removeStorageItem(key: string) {
      if (!bridgeAvailable || shouldIgnoreStorageKey(key))
        return
      return await callBridge<void>('removeItem', [key])
    },
  } satisfies Partial<ServerFunctions>
}

const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
])

function isLoopbackHost(hostname: string) {
  return LOOPBACK_HOSTS.has(hostname) || hostname.endsWith('.localhost') || hostname.startsWith('127.')
}

async function postWithFetch(url: URL, body: string, method: string) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    return { status: res.status, text: await res.text() }
  }
  catch (error) {
    const hint = url.protocol === 'https:'
      ? ' If the dev server uses a self-signed certificate, make sure Node trusts it (for example with NODE_EXTRA_CA_CERTS).'
      : ''
    throw new Error(`Storage bridge request "${method}" to ${url.origin} failed.${hint}`, { cause: error })
  }
}

/**
 * The dev server's own HTTPS certificate is often self-signed, which `fetch`
 * rejects. The request never leaves this machine, so skip verification here.
 */
function postToLocalHttps(url: URL, body: string) {
  return new Promise<{ status: number, text: string }>((resolve, reject) => {
    const req = httpsRequest(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
      rejectUnauthorized: false,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        text: Buffer.concat(chunks).toString('utf8'),
      }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}
