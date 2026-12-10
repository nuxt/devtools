import type { Nuxt } from 'nuxt/schema'
import type { NuxtDevtoolsServerContext } from '../src/types'
import { existsSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { addTemplate } from '@nuxt/kit'
import { hash } from 'devframe/utils/hash'
import { join, normalize } from 'pathe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupOptionsRPC } from '../src/server-rpc/options'
import { clearLocalOptions, readLocalOptions, writeLocalOptions } from '../src/utils/local-options'
import { fakeNuxt } from './fake-nuxt'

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
    addVitePlugin: vi.fn(),
    extendViteConfig: vi.fn(),
  }
})

describe('local-options', () => {
  let baseDir: string
  let rootDir: string
  let xdgConfigHome: string

  beforeEach(async () => {
    baseDir = normalize(await fsp.mkdtemp(join(tmpdir(), 'devtools-local-options-')))
    rootDir = join(baseDir, 'project')
    xdgConfigHome = join(baseDir, 'xdg-config')
    await fsp.mkdir(rootDir, { recursive: true })
    await fsp.mkdir(xdgConfigHome, { recursive: true })
    vi.stubEnv('XDG_CONFIG_HOME', xdgConfigHome)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    await fsp.rm(baseDir, { recursive: true, force: true })
  })

  it('defaults to XDG_CONFIG_HOME/.nuxt/devtools when optionsDir is not set', async () => {
    await writeLocalOptions({ scale: 1.25 }, { root: rootDir })

    const expectedFile = join(xdgConfigHome, '.nuxt/devtools', `${hash(rootDir)}.json`)
    expect(existsSync(expectedFile)).toBe(true)

    const loaded = await readLocalOptions({ scale: 1 }, { root: rootDir })
    expect(loaded).toEqual({ scale: 1.25 })

    await clearLocalOptions({ root: rootDir })
    expect(existsSync(expectedFile)).toBe(false)
  })

  it('resolves a relative optionsDir against root', async () => {
    const searchOptions = {
      root: rootDir,
      optionsDir: '.nuxt/devtools',
    }

    await writeLocalOptions({ scale: 1.5 }, searchOptions)

    const expectedFile = join(rootDir, '.nuxt/devtools', `${hash(rootDir)}.json`)
    const defaultFile = join(xdgConfigHome, '.nuxt/devtools', `${hash(rootDir)}.json`)
    expect(existsSync(expectedFile)).toBe(true)
    expect(existsSync(defaultFile)).toBe(false)

    const loaded = await readLocalOptions({ scale: 1 }, searchOptions)
    expect(loaded).toEqual({ scale: 1.5 })

    await clearLocalOptions(searchOptions)
    expect(existsSync(expectedFile)).toBe(false)
  })

  it('uses an absolute optionsDir directly', async () => {
    const customDir = join(baseDir, 'custom-options')
    const searchOptions = {
      root: rootDir,
      key: 'serverRoutes',
      optionsDir: customDir,
    }

    await writeLocalOptions({ view: 'list' }, searchOptions)

    const expectedFile = join(customDir, `${hash(`${rootDir}:serverRoutes`)}.json`)
    const defaultFile = join(xdgConfigHome, '.nuxt/devtools', `${hash(`${rootDir}:serverRoutes`)}.json`)
    expect(existsSync(expectedFile)).toBe(true)
    expect(existsSync(defaultFile)).toBe(false)

    const loaded = await readLocalOptions({ view: 'tree' }, searchOptions)
    expect(loaded).toEqual({ view: 'list' })

    await clearLocalOptions(searchOptions)
    expect(existsSync(expectedFile)).toBe(false)
  })

  it('falls back to the default directory when optionsDir is an empty string', async () => {
    const searchOptions = {
      root: rootDir,
      optionsDir: '',
    }

    await writeLocalOptions({ scale: 1.1 }, searchOptions)

    const expectedFile = join(xdgConfigHome, '.nuxt/devtools', `${hash(rootDir)}.json`)
    expect(existsSync(expectedFile)).toBe(true)
  })

  it('threads optionsDir through setupOptionsRPC read, write, and clear', async () => {
    const ctx = {
      nuxt: {
        options: { rootDir },
        callHook: vi.fn(),
      } as unknown as Nuxt,
      options: {
        enabled: true,
        optionsDir: '.nuxt/devtools',
      },
    } as unknown as NuxtDevtoolsServerContext

    const rpc = setupOptionsRPC(ctx)
    try {
      await rpc.getOptions('ui')
      await rpc.clearOptions()
      await rpc.updateOptions('ui', { scale: 1.4 })

      const uiFile = join(rootDir, '.nuxt/devtools', `${hash(rootDir)}.json`)
      const defaultUiFile = join(xdgConfigHome, '.nuxt/devtools', `${hash(rootDir)}.json`)
      expect(existsSync(uiFile)).toBe(true)
      expect(existsSync(defaultUiFile)).toBe(false)

      await rpc.updateOptions('assets', { view: 'list' })
      const assetsFile = join(rootDir, '.nuxt/devtools', `${hash(`${rootDir}:assets`)}.json`)
      expect(existsSync(assetsFile)).toBe(true)

      // Recreate RPC to ensure fresh read from optionsDir rather than in-memory cache
      await rpc.clearOptions()
      expect(existsSync(uiFile)).toBe(false)

      const freshRpc = setupOptionsRPC(ctx)
      await freshRpc.getOptions('ui')
      const assets = await freshRpc.getOptions('assets')
      expect(assets.view).toBe('list')
    }
    finally {
      await rpc.clearOptions()
    }
  })

  it('reads devtools/settings.mjs template options from optionsDir in enableModule', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('TEST', '')

    const customDir = join(rootDir, '.nuxt/devtools')
    await fsp.mkdir(customDir, { recursive: true })
    await fsp.writeFile(
      join(customDir, `${hash(rootDir)}.json`),
      JSON.stringify({
        root: rootDir,
        hash: hash(rootDir),
        settings: { scale: 1.75 },
      }),
      'utf-8',
    )

    const nuxt = fakeNuxt()
    nuxt.options.rootDir = rootDir

    const { enableModule } = await import('../src/module-main')
    await enableModule({
      enabled: true,
      optionsDir: '.nuxt/devtools',
      dataInspector: false,
      viteInspect: false,
      componentInspector: false,
      vueDevTools: false,
      codeServer: { enabled: false },
    } as any, nuxt)

    const templateCall = vi.mocked(addTemplate).mock.calls.find(
      ([template]) => typeof template === 'object' && template.filename === 'devtools/settings.mjs',
    )
    expect(templateCall).toBeDefined()

    const template = templateCall![0] as { getContents: () => Promise<string> }
    const contents = await template.getContents()
    expect(contents).toContain('"scale":1.75')
  })
})
