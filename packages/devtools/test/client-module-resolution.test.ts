import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin, ViteDevServer } from 'vite'
import type { ClientModuleResolutionOptions } from '../src/utils/client-module-resolution'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { resolveClientModuleSpecifier } from '@devframes/hub/client'
import { DevTools } from '@vitejs/devtools'
import { VueTracer } from 'vite-plugin-vue-tracer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyClientModuleResolution, resolveClientModuleResolution } from '../src/utils/client-module-resolution'
import { fakeNuxt } from './fake-nuxt'

const mocks = vi.hoisted(() => ({
  vitePlugins: [] as Plugin[],
}))

vi.mock('@nuxt/kit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nuxt/kit')>()
  return {
    ...actual,
    addImports: vi.fn(),
    addPlugin: vi.fn(),
    addTemplate: vi.fn(),
    addVitePlugin: vi.fn((plugin: Plugin | Plugin[]) => {
      mocks.vitePlugins.push(...(Array.isArray(plugin)
        ? plugin
        : [plugin]))
    }),
    extendViteConfig: vi.fn(),
  }
})

interface MiddlewareLayer {
  route: string
  handle: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void
}

function createFakeMiddlewares() {
  const stack: MiddlewareLayer[] = []
  return {
    stack,
    use(
      routeOrHandle: string | MiddlewareLayer['handle'],
      maybeHandle?: MiddlewareLayer['handle'],
    ) {
      if (typeof routeOrHandle === 'function')
        stack.push({ route: '', handle: routeOrHandle })
      else if (maybeHandle)
        stack.push({ route: routeOrHandle, handle: maybeHandle })
    },
    async dispatch(url: string): Promise<{ statusCode: number, body: string, headers: Record<string, string> }> {
      const headers: Record<string, string> = {}
      const chunks: string[] = []
      let ended = false

      const req = Object.assign(new EventEmitter(), {
        method: 'GET',
        url,
        originalUrl: url,
        headers: { host: 'localhost:3000' },
        socket: { encrypted: false, remoteAddress: '127.0.0.1' },
      }) as unknown as IncomingMessage

      let resolveDone!: () => void
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve
      })

      const rawRes = Object.assign(new EventEmitter(), {
        statusCode: 200,
        writableEnded: false,
        headersSent: false,
        setHeader(name: string, value: string | string[]) {
          headers[name.toLowerCase()] = Array.isArray(value)
            ? value.join(', ')
            : String(value)
          return rawRes
        },
        getHeader(name: string) {
          return headers[name.toLowerCase()]
        },
        writeHead(statusCode: number, head?: Record<string, string>) {
          rawRes.statusCode = statusCode
          if (head) {
            for (const [k, v] of Object.entries(head))
              headers[k.toLowerCase()] = String(v)
          }
          return rawRes
        },
        write(chunk: unknown, encodingOrCb?: unknown, maybeCb?: unknown) {
          const cb = typeof encodingOrCb === 'function'
            ? encodingOrCb
            : typeof maybeCb === 'function'
              ? maybeCb
              : undefined
          if (chunk != null && typeof chunk !== 'function') {
            chunks.push(typeof chunk === 'string'
              ? chunk
              : Buffer.from(chunk as Uint8Array).toString('utf8'))
          }
          cb?.()
          return true
        },
        end(chunk?: unknown, encodingOrCb?: unknown, maybeCb?: unknown) {
          const cb = typeof chunk === 'function'
            ? chunk
            : typeof encodingOrCb === 'function'
              ? encodingOrCb
              : typeof maybeCb === 'function'
                ? maybeCb
                : undefined
          if (ended) {
            cb?.()
            return rawRes
          }
          ended = true
          rawRes.writableEnded = true
          if (chunk != null && typeof chunk !== 'function') {
            chunks.push(typeof chunk === 'string'
              ? chunk
              : Buffer.from(chunk as Uint8Array).toString('utf8'))
          }
          cb?.()
          rawRes.emit('finish')
          resolveDone()
          return rawRes
        },
      })
      const res = rawRes as unknown as ServerResponse

      let index = 0
      const next = (err?: unknown): void => {
        if (err)
          throw err
        if (ended || index >= stack.length) {
          if (!ended) {
            res.statusCode = 404
            res.end('')
          }
          return
        }
        const layer = stack[index++]!
        const [pathname = ''] = (req.url ?? '').split('?')
        if (layer.route && pathname !== layer.route && !pathname.startsWith(`${layer.route}/`))
          return next()

        const prevUrl = req.url ?? ''
        if (layer.route) {
          const stripped = prevUrl.slice(layer.route.length)
          req.url = stripped.startsWith('/') || stripped.startsWith('?') || stripped === ''
            ? stripped || '/'
            : `/${stripped}`
        }
        layer.handle(req, res, (nextErr) => {
          req.url = prevUrl
          next(nextErr)
        })
      }

      queueMicrotask(() => req.emit('end'))
      next()
      await donePromise

      return {
        statusCode: res.statusCode,
        body: chunks.join(''),
        headers,
      }
    },
  }
}

async function bootDevToolsHub(options: {
  baseURL?: string
  buildAssetsDir?: string
  viteBase?: string
  runPostHooks?: boolean
} = {}) {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('TEST', '')

  const nuxt = fakeNuxt()
  if (options.baseURL !== undefined)
    nuxt.options.app.baseURL = options.baseURL
  if (options.buildAssetsDir !== undefined)
    nuxt.options.app.buildAssetsDir = options.buildAssetsDir

  const { enableModule } = await import('../src/module-main')
  await enableModule({
    disableAuthorization: true,
    dataInspector: false,
    viteInspect: false,
    componentInspector: false,
    vueDevTools: false,
    codeServer: { enabled: false },
  } as any, nuxt)

  const nuxtDevToolsPlugin = mocks.vitePlugins.find(p => p.name === 'nuxt:devtools')!
  const vueTracerPlugin = VueTracer({
    viteDevtools: { onPick: 'none' },
  }) as Plugin
  const devToolsPlugins = await DevTools({
    clientAuth: false,
    builtinDevTools: false,
  })
  const allPlugins = [
    ...devToolsPlugins,
    vueTracerPlugin,
    nuxtDevToolsPlugin,
  ]

  const middlewares = createFakeMiddlewares()
  const viteServer = {
    httpServer: null,
    middlewares,
    config: {
      command: 'serve',
      root: nuxt.options.rootDir,
      base: options.viteBase,
      build: { ssr: false },
      server: { host: 'localhost', port: 3000 },
      plugins: allPlugins,
    },
  } as unknown as ViteDevServer

  const postHooks: Array<(() => void) | undefined> = []
  for (const plugin of allPlugins) {
    const hook = plugin.configureServer
    if (!hook)
      continue
    const handler = typeof hook === 'function'
      ? hook
      : hook.handler
    const post = await handler.call({} as any, viteServer)
    if (typeof post === 'function')
      postHooks.push(post)
  }

  if (options.runPostHooks !== false) {
    for (const post of postHooks)
      post?.()
  }

  const close = async () => {
    for (const plugin of allPlugins) {
      const hook = plugin.closeBundle
      if (!hook)
        continue
      const handler = typeof hook === 'function'
        ? hook
        : hook.handler
      await handler.call({} as any)
    }
  }

  return { middlewares, close }
}

afterEach(() => {
  mocks.vitePlugins.length = 0
  vi.unstubAllEnvs()
})

describe('resolveClientModuleResolution', () => {
  it.each<[string, ClientModuleResolutionOptions | undefined, string]>([
    ['defaults to /_nuxt/@id/{specifier}', undefined, '/_nuxt/@id/{specifier}'],
    [
      'combines custom baseURL and default buildAssetsDir',
      { baseURL: '/docs/' },
      '/docs/_nuxt/@id/{specifier}',
    ],
    [
      'normalizes missing leading and trailing slashes',
      { baseURL: 'docs', buildAssetsDir: '_assets' },
      '/docs/_assets/@id/{specifier}',
    ],
    [
      'handles nested baseURL and custom buildAssetsDir with slashes',
      { baseURL: '/org/app/', buildAssetsDir: '/_build/' },
      '/org/app/_build/@id/{specifier}',
    ],
    [
      'collapses duplicate slashes across segments',
      { baseURL: '//org//app//', buildAssetsDir: '///_nuxt///' },
      '/org/app/_nuxt/@id/{specifier}',
    ],
    [
      'handles root / buildAssetsDir on root baseURL without double slashes',
      { baseURL: '/', buildAssetsDir: '/' },
      '/@id/{specifier}',
    ],
    [
      'handles empty buildAssetsDir on root baseURL',
      { baseURL: '/', buildAssetsDir: '' },
      '/@id/{specifier}',
    ],
    [
      'handles root / buildAssetsDir under a subpath baseURL',
      { baseURL: '/subpath/', buildAssetsDir: '/' },
      '/subpath/@id/{specifier}',
    ],
    [
      'normalizes relative ./ prefixes to root-relative paths',
      { baseURL: './', buildAssetsDir: './_nuxt/' },
      '/_nuxt/@id/{specifier}',
    ],
    [
      'uses explicit viteBase when provided',
      { baseURL: '/', buildAssetsDir: '/_nuxt/', viteBase: '/custom-vite' },
      '/custom-vite/@id/{specifier}',
    ],
    [
      'supports explicit root / viteBase',
      { viteBase: '/' },
      '/@id/{specifier}',
    ],
    [
      'normalizes relative ./ viteBase to root /',
      { viteBase: './' },
      '/@id/{specifier}',
    ],
    [
      'extracts pathname when viteBase is a full URL',
      { viteBase: 'https://cdn.example.com/sub/_nuxt/' },
      '/sub/_nuxt/@id/{specifier}',
    ],
    [
      'prefers viteServerBase over viteBase and app options',
      {
        baseURL: '/app/',
        buildAssetsDir: '/_nuxt/',
        viteBase: '/vite/',
        viteServerBase: '/server-base',
      },
      '/server-base/@id/{specifier}',
    ],
  ])('%s', (_label, input, expected) => {
    expect(resolveClientModuleResolution(input)).toBe(expected)
  })
})

describe('applyClientModuleResolution', () => {
  it('preserves existing dock staticConfig properties while updating clientModuleResolution', () => {
    const nuxt = fakeNuxt()
    nuxt.options.app.baseURL = '/portal/'
    nuxt.options.app.buildAssetsDir = '/_assets/'

    const ctx: any = {
      viteConfig: {
        command: 'serve',
        build: { ssr: false },
      },
      staticConfig: {
        dock: {
          clientModuleResolution: '/@id/{specifier}',
          extra: true,
        },
      },
    }

    const resolved = applyClientModuleResolution(ctx, nuxt)
    expect(resolved).toBe('/portal/_assets/@id/{specifier}')
    expect(ctx.staticConfig.dock).toEqual({
      clientModuleResolution: '/portal/_assets/@id/{specifier}',
      extra: true,
    })
  })
})

describe('vite DevTools client module resolution in Nuxt', () => {
  it('prefixes bare-specifier dock imports (vue-tracer picker) with default /_nuxt/ base', async () => {
    const hub = await bootDevToolsHub({ viteBase: '/_nuxt/' })
    try {
      const metaRes = await hub.middlewares.dispatch('/__devtools/__connection.json')
      expect(metaRes.statusCode).toBe(200)
      const meta = JSON.parse(metaRes.body)
      expect(meta.configs?.dock?.clientModuleResolution).toBe('/_nuxt/@id/{specifier}')

      const resolvedPickerUrl = resolveClientModuleSpecifier(
        'vite-plugin-vue-tracer/client/vite-devtools',
        {
          template: meta.configs?.dock?.clientModuleResolution,
          metaBaseUrl: 'http://localhost:3000/__devtools/',
        },
      )
      expect(resolvedPickerUrl).toBe('http://localhost:3000/_nuxt/@id/vite-plugin-vue-tracer/client/vite-devtools')

      const importsRes = await hub.middlewares.dispatch('/__devtools/__client-imports.js')
      expect(importsRes.statusCode).toBe(200)
      expect(importsRes.body).toContain('import("/_nuxt/@id/vite-plugin-vue-tracer/client/vite-devtools")')
    }
    finally {
      await hub.close()
    }
  })

  it('keeps the Nuxt Vite base even before configureServer post hooks run', async () => {
    const hub = await bootDevToolsHub({
      viteBase: '/_nuxt/',
      runPostHooks: false,
    })
    try {
      const metaRes = await hub.middlewares.dispatch('/__devtools/__connection.json')
      const meta = JSON.parse(metaRes.body)
      expect(meta.configs?.dock?.clientModuleResolution).toBe('/_nuxt/@id/{specifier}')
    }
    finally {
      await hub.close()
    }
  })

  it('derives custom app.baseURL + app.buildAssetsDir when viteConfig.base is unset', async () => {
    const hub = await bootDevToolsHub({
      baseURL: '/docs',
      buildAssetsDir: '_assets',
    })
    try {
      const metaRes = await hub.middlewares.dispatch('/__devtools/__connection.json')
      const meta = JSON.parse(metaRes.body)
      expect(meta.configs?.dock?.clientModuleResolution).toBe('/docs/_assets/@id/{specifier}')

      const resolvedPickerUrl = resolveClientModuleSpecifier(
        'vite-plugin-vue-tracer/client/vite-devtools',
        {
          template: meta.configs?.dock?.clientModuleResolution,
          metaBaseUrl: 'http://localhost:3000/__devtools/',
        },
      )
      expect(resolvedPickerUrl).toBe('http://localhost:3000/docs/_assets/@id/vite-plugin-vue-tracer/client/vite-devtools')
    }
    finally {
      await hub.close()
    }
  })

  it('handles root / Vite base without double slashes', async () => {
    const hub = await bootDevToolsHub({
      baseURL: '/',
      buildAssetsDir: '/',
      viteBase: '/',
    })
    try {
      const metaRes = await hub.middlewares.dispatch('/__devtools/__connection.json')
      const meta = JSON.parse(metaRes.body)
      expect(meta.configs?.dock?.clientModuleResolution).toBe('/@id/{specifier}')

      const resolvedPickerUrl = resolveClientModuleSpecifier(
        'vite-plugin-vue-tracer/client/vite-devtools',
        {
          template: meta.configs?.dock?.clientModuleResolution,
          metaBaseUrl: 'http://localhost:3000/__devtools/',
        },
      )
      expect(resolvedPickerUrl).toBe('http://localhost:3000/@id/vite-plugin-vue-tracer/client/vite-devtools')
    }
    finally {
      await hub.close()
    }
  })

  it('skips SSR Vite contexts during plugin setup', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('TEST', '')
    const nuxt = fakeNuxt()
    const { enableModule } = await import('../src/module-main')
    await enableModule({
      dataInspector: false,
      viteInspect: false,
      componentInspector: false,
      vueDevTools: false,
      codeServer: { enabled: false },
    } as any, nuxt)

    const plugin = mocks.vitePlugins.find(p => p.name === 'nuxt:devtools') as any
    const ssrCtx = {
      viteConfig: {
        command: 'build',
        build: { ssr: true },
      },
      staticConfig: {},
    }
    await plugin.devtools.setup(ssrCtx)
    expect(ssrCtx.staticConfig).toEqual({})
  })
})
