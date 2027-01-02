import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createMcpGuardPlugin,
  extractHostHostname,
  isMcpRequestPath,
  isProxiedRemoteMcpRequest,
} from '../src/utils/mcp-guard'
import { fakeNuxt } from './fake-nuxt'

const mocks = vi.hoisted(() => ({
  vitePlugins: [] as Plugin[],
  extendViteConfig: vi.fn(),
}))

vi.mock('@vitejs/devtools', () => ({
  DevTools: vi.fn(() => []),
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
    extendViteConfig: mocks.extendViteConfig,
  }
})

afterEach(() => {
  mocks.vitePlugins.length = 0
  mocks.extendViteConfig.mockClear()
  vi.unstubAllEnvs()
})

describe('mcp default configuration (GHSA-wf4h-r7rj-6qx7)', () => {
  it('defaults vite.devtools.mcp to false when options.mcp is omitted', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('TEST', '')
    const nuxt = fakeNuxt()
    const { enableModule } = await import('../src/module-main')

    await enableModule({
      enabled: true,
      dataInspector: false,
      viteInspect: false,
      componentInspector: false,
      vueDevTools: false,
      codeServer: { enabled: false },
    } as any, nuxt)

    const config: { devtools?: { mcp?: unknown } } = {}
    for (const [extend] of mocks.extendViteConfig.mock.calls)
      extend(config)

    expect(config.devtools?.mcp).toBe(false)
  })

  it('forwards an explicit options.mcp opt-in and respects vite.devtools.mcp precedence', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('TEST', '')
    const nuxt = fakeNuxt()
    const { enableModule } = await import('../src/module-main')

    await enableModule({
      enabled: true,
      mcp: { authorization: 'secret-token' },
      dataInspector: false,
      viteInspect: false,
      componentInspector: false,
      vueDevTools: false,
      codeServer: { enabled: false },
    } as any, nuxt)

    const configWithDefault: { devtools?: { mcp?: unknown } } = {}
    for (const [extend] of mocks.extendViteConfig.mock.calls)
      extend(configWithDefault)
    expect(configWithDefault.devtools?.mcp).toEqual({ authorization: 'secret-token' })

    const configWithViteOverride: { devtools?: { mcp?: unknown } } = {
      devtools: { mcp: 'auto' },
    }
    for (const [extend] of mocks.extendViteConfig.mock.calls)
      extend(configWithViteOverride)
    expect(configWithViteOverride.devtools?.mcp).toBe('auto')
  })
})

describe('mcp request path matching', () => {
  it.each([
    [
      '/__devtools/__mcp',
      '/',
      '__mcp',
      true,
    ],
    [
      '/__devtools/__mcp?foo=1',
      '/',
      '__mcp',
      true,
    ],
    [
      '/__devtools/__mcp/sse',
      '/',
      '__mcp',
      true,
    ],
    [
      '/_nuxt/__devtools/__mcp',
      '/_nuxt/',
      '__mcp',
      true,
    ],
    [
      '/__devtools/foo/../__mcp',
      '/',
      '__mcp',
      true,
    ],
    [
      '/__devtools/%5f%5fmcp',
      '/',
      '__mcp',
      true,
    ],
    [
      '/__devtools/custom-mcp',
      '/',
      'custom-mcp',
      true,
    ],
    [
      '/__devtools/__mcp2',
      '/',
      '__mcp',
      false,
    ],
    [
      '/__devtools/__connection.json',
      '/',
      '__mcp',
      false,
    ],
    ['/', '/', '__mcp', false],
  ])('isMcpRequestPath(%j, %j, %j) -> %s', (url, base, segment, expected) => {
    expect(isMcpRequestPath(url, base, segment)).toBe(expected)
  })
})

describe('extractHostHostname', () => {
  it.each([
    ['localhost:3000', 'localhost'],
    ['127.0.0.1:3000', '127.0.0.1'],
    ['[::1]:3000', '[::1]'],
    ['app.localhost', 'app.localhost'],
    ['lab-four-random-words.trycloudflare.com', 'lab-four-random-words.trycloudflare.com'],
    ['bad host/path', null],
    ['', null],
  ])('extractHostHostname(%j) -> %j', (header, expected) => {
    expect(extractHostHostname(header)).toBe(expected)
  })
})

describe('isProxiedRemoteMcpRequest', () => {
  it('allows direct loopback requests', () => {
    expect(isProxiedRemoteMcpRequest({ host: 'localhost:3000' })).toBe(false)
    expect(isProxiedRemoteMcpRequest({ host: '127.0.0.1:3000' })).toBe(false)
    expect(isProxiedRemoteMcpRequest({ host: '[::1]:3000' })).toBe(false)
    expect(isProxiedRemoteMcpRequest({ host: 'app.localhost:3000' })).toBe(false)
  })

  it('allows local reverse proxies forwarding loopback traffic', () => {
    expect(isProxiedRemoteMcpRequest({
      'host': 'app.localhost',
      'x-forwarded-host': 'app.localhost',
      'x-forwarded-for': '127.0.0.1',
      'forwarded': 'for=127.0.0.1;proto=https',
    })).toBe(false)
  })

  it('blocks cloudflared / nuxt dev --tunnel requests', () => {
    expect(isProxiedRemoteMcpRequest({
      'host': 'lab-four-random-words.trycloudflare.com',
      'cf-connecting-ip': '203.0.113.7',
      'x-forwarded-for': '203.0.113.7',
      'x-forwarded-proto': 'https',
    })).toBe(true)
  })

  it('blocks requests with a non-loopback Host header even without forwarding headers', () => {
    expect(isProxiedRemoteMcpRequest({
      host: 'example.ngrok-free.app',
    })).toBe(true)
  })

  it('blocks requests with non-loopback forwarding headers even when Host is localhost', () => {
    expect(isProxiedRemoteMcpRequest({
      'host': 'localhost:3000',
      'x-forwarded-for': '127.0.0.1, 203.0.113.7',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      'host': 'localhost:3000',
      'cf-connecting-ip': '203.0.113.7',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      'host': 'localhost:3000',
      'true-client-ip': '203.0.113.7',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      'host': 'localhost:3000',
      'x-real-ip': '198.51.100.4',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      host: 'localhost:3000',
      forwarded: 'for=203.0.113.7;proto=https',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      host: 'localhost:3000',
      forwarded: 'for=_hidden',
    })).toBe(true)
    expect(isProxiedRemoteMcpRequest({
      'host': 'localhost:3000',
      'x-forwarded-host': 'tunnel.example.com',
    })).toBe(true)
  })
})

describe('createMcpGuardPlugin', () => {
  function setupMiddleware(devtoolsConfig: unknown, defaultMcp: any) {
    const middlewares: Array<(req: IncomingMessage, res: ServerResponse, next: () => void) => void> = []
    const plugin = createMcpGuardPlugin(defaultMcp)
    const hook = plugin.configureServer as { handler: (server: any) => void }
    hook.handler({
      config: {
        base: '/',
        build: { ssr: false },
        devtools: devtoolsConfig,
      },
      middlewares: {
        use(fn: any) {
          middlewares.push(fn)
        },
      },
    })
    return middlewares
  }

  it('registers no middleware when mcp is disabled or protected with authorization', () => {
    expect(setupMiddleware({ mcp: false }, false)).toHaveLength(0)
    expect(setupMiddleware(undefined, false)).toHaveLength(0)
    expect(setupMiddleware({
      mcp: { authorization: 'secret' },
    }, false)).toHaveLength(0)
    expect(setupMiddleware({
      mcp: {
        allowedOrigins: ['https://example.com'],
      },
    }, false)).toHaveLength(0)
  })

  it('returns 403 for tunneled requests when mcp is enabled without authorization', () => {
    const [middleware] = setupMiddleware({ mcp: true }, true)
    expect(middleware).toBeTypeOf('function')

    const headers: Record<string, string> = {}
    const res = {
      statusCode: 200,
      setHeader: (k: string, v: string) => { headers[k] = v },
      end: vi.fn(),
    } as unknown as ServerResponse
    const next = vi.fn()

    middleware!({
      url: '/__devtools/__mcp',
      headers: {
        'host': 'lab-four-random-words.trycloudflare.com',
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': '203.0.113.7',
        'origin': 'http://localhost:3000',
      },
    } as unknown as IncomingMessage, res, next)

    expect(res.statusCode).toBe(403)
    expect(res.end).toHaveBeenCalledOnce()
    expect(next).not.toHaveBeenCalled()
  })

  it('passes through direct loopback MCP requests and unrelated paths', () => {
    const [middleware] = setupMiddleware({ mcp: 'auto' }, 'auto')
    expect(middleware).toBeTypeOf('function')

    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse
    const next = vi.fn()

    middleware!({
      url: '/__devtools/__mcp',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
    } as unknown as IncomingMessage, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.end).not.toHaveBeenCalled()

    middleware!({
      url: '/',
      headers: {
        'host': 'lab-four-random-words.trycloudflare.com',
        'cf-connecting-ip': '203.0.113.7',
      },
    } as unknown as IncomingMessage, res, next)

    expect(next).toHaveBeenCalledTimes(2)
    expect(res.end).not.toHaveBeenCalled()
  })
})
