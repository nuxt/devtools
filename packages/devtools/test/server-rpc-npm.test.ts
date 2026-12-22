import type { Agent, DetectResult } from 'package-manager-detector'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startSubprocess } from '@nuxt/devtools-kit'
import { detect } from 'package-manager-detector'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdateOf } from '../src/npm'
import {
  assertValidNpmCommand,
  assertValidNpmPackageName,
  isValidNpmPackageName,
  setupNpmRPC,
} from '../src/server-rpc/npm'

vi.mock('@nuxt/devtools-kit', () => ({
  startSubprocess: vi.fn(),
}))

vi.mock('package-manager-detector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('package-manager-detector')>()
  return {
    ...actual,
    detect: vi.fn(),
  }
})

vi.mock('../src/npm', () => ({
  checkForUpdateOf: vi.fn(),
}))

const VALID_TOKEN = 'valid-token'
const INITIAL_NUXT_CONFIG = 'export default defineNuxtConfig({\n  modules: [\'@nuxt/eslint\'],\n})\n'

function createSubprocessStub() {
  return {
    getProcess: () => Promise.resolve({ exitCode: 0, stderr: '' }),
    terminate: vi.fn(),
    restart: vi.fn(),
    clear: vi.fn(),
  }
}

function createAuthStub() {
  return vi.fn(async (token: string) => {
    if (token !== VALID_TOKEN)
      throw new Error('[Nuxt DevTools] Invalid dev auth token.')
  })
}

function createNpmRPC(rootDir: string, nuxtConfigFile: string) {
  const ensureDevAuthToken = createAuthStub()
  const rpc = setupNpmRPC({
    nuxt: {
      options: {
        rootDir,
        _nuxtConfigFile: nuxtConfigFile,
      },
    },
    ensureDevAuthToken,
  } as any)
  return { rpc, ensureDevAuthToken }
}

function mockDetectedAgent(agent: Agent) {
  const name = agent.split('@')[0] as DetectResult['name']
  vi.mocked(detect).mockResolvedValue({ name, agent })
}

describe('npm package name and command validation', () => {
  const validPackageNames = [
    'nuxt',
    'a',
    '0-9',
    'lodash.merge',
    'foo_bar',
    'my-pkg-123',
    '@nuxt/devtools',
    '@nuxtjs/tailwindcss',
    '@a/b',
    '@my-org.1/pkg_name-2.0',
    'a'.repeat(214),
  ]

  const invalidPackageNames: unknown[] = [
    'file:///tmp/evil',
    'file:../evil',
    'http://evil.example/pkg.tgz',
    'https://evil.example/pkg.tgz',
    'git+https://github.com/evil/pkg.git',
    'npm:evil',
    'github:evil/pkg',
    'workspace:*',
    'nuxt@npm:evil',
    'nuxt@1.0.0',
    'nuxt@latest',
    '@nuxt/devtools@3.0.0',
    '--registry=https://evil.example',
    '-D',
    '-g',
    '../evil',
    './evil',
    '/etc/passwd',
    '@scope/../evil',
    'foo..bar',
    '@a..b/pkg',
    'foo/bar',
    '@scope/pkg/subpath',
    '@scope/',
    '@/pkg',
    '.hidden',
    '_private',
    '@.scope/pkg',
    '@scope/.pkg',
    '@scope/_pkg',
    '@scope/-pkg',
    'Nuxt',
    '@Nuxt/devtools',
    '',
    'a'.repeat(215),
    'nuxt ',
    ' nuxt',
    'nuxt\n',
    'nuxt\0',
    'nuxt\t',
    'foo bar',
    null,
    undefined,
    123,
    {},
    ['nuxt'],
    Object.create(null),
  ]

  it.each(validPackageNames)('accepts valid bare npm package name %j', (name) => {
    expect(isValidNpmPackageName(name)).toBe(true)
    expect(() => assertValidNpmPackageName(name)).not.toThrow()
  })

  it.each(invalidPackageNames)('rejects invalid npm package name %j', (name) => {
    expect(isValidNpmPackageName(name)).toBe(false)
    expect(() => assertValidNpmPackageName(name)).toThrow(/invalid npm package name/i)
  })

  it.each(['install', 'update', 'uninstall'] as const)('accepts allowed npm command %j', (command) => {
    expect(() => assertValidNpmCommand(command)).not.toThrow()
  })

  it.each([
    'exec',
    'run',
    'add',
    'remove',
    'install --registry=https://evil.example',
    '',
    null,
    undefined,
    123,
  ])('rejects disallowed npm command %j', (command) => {
    expect(() => assertValidNpmCommand(command)).toThrow(/invalid npm command/i)
  })
})

describe('setupNpmRPC hardening', () => {
  let rootDir: string
  let nuxtConfigFile: string

  beforeEach(async () => {
    rootDir = await fsp.mkdtemp(join(tmpdir(), 'nuxt-devtools-npm-test-'))
    nuxtConfigFile = join(rootDir, 'nuxt.config.ts')
    await fsp.writeFile(nuxtConfigFile, INITIAL_NUXT_CONFIG, 'utf-8')

    vi.mocked(detect).mockReset()
    vi.mocked(startSubprocess).mockReset()
    vi.mocked(startSubprocess).mockReturnValue(createSubprocessStub() as any)
    vi.mocked(checkForUpdateOf).mockReset()
    mockDetectedAgent('pnpm')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fsp.rm(rootDir, { recursive: true, force: true })
  })

  describe('input validation across all 5 RPC entry points', () => {
    const hostileNames = [
      'file:///tmp/evil',
      'https://evil.example/pkg.tgz',
      'nuxt@npm:evil',
      'nuxt@latest',
      '--registry=https://evil.example',
      '../evil',
      '@scope/../evil',
      '',
      null as any,
    ]

    it.each(hostileNames)('getNpmCommand rejects %j before detecting package manager', async (name) => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.getNpmCommand('install', name)).rejects.toThrow(/invalid npm package name/i)
      expect(detect).not.toHaveBeenCalled()
      expect(startSubprocess).not.toHaveBeenCalled()
    })

    it('getNpmCommand rejects invalid command before detecting package manager', async () => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.getNpmCommand('exec' as any, 'nuxt')).rejects.toThrow(/invalid npm command/i)
      expect(detect).not.toHaveBeenCalled()
    })

    it.each(hostileNames)('runNpmCommand rejects %j before spawning subprocess', async (name) => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.runNpmCommand(VALID_TOKEN, 'install', name)).rejects.toThrow(/invalid npm package name/i)
      expect(startSubprocess).not.toHaveBeenCalled()
    })

    it('runNpmCommand rejects invalid command before spawning subprocess', async () => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.runNpmCommand(VALID_TOKEN, 'exec' as any, 'nuxt')).rejects.toThrow(/invalid npm command/i)
      expect(startSubprocess).not.toHaveBeenCalled()
    })

    it('runNpmCommand rejects invalid auth token before validation or subprocess', async () => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.runNpmCommand('invalid', 'install', 'nuxt')).rejects.toThrow(/invalid dev auth token/i)
      expect(startSubprocess).not.toHaveBeenCalled()
    })

    it.each(hostileNames)('installNuxtModule rejects %j without spawning or modifying config', async (name) => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.installNuxtModule(VALID_TOKEN, name, true)).rejects.toThrow(/invalid npm package name/i)
      await expect(rpc.installNuxtModule(VALID_TOKEN, name, false)).rejects.toThrow(/invalid npm package name/i)
      expect(startSubprocess).not.toHaveBeenCalled()
      expect(await fsp.readFile(nuxtConfigFile, 'utf-8')).toBe(INITIAL_NUXT_CONFIG)
    })

    it.each(hostileNames)('uninstallNuxtModule rejects %j without spawning or modifying config', async (name) => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.uninstallNuxtModule(VALID_TOKEN, name, true)).rejects.toThrow(/invalid npm package name/i)
      await expect(rpc.uninstallNuxtModule(VALID_TOKEN, name, false)).rejects.toThrow(/invalid npm package name/i)
      expect(startSubprocess).not.toHaveBeenCalled()
      expect(await fsp.readFile(nuxtConfigFile, 'utf-8')).toBe(INITIAL_NUXT_CONFIG)
    })

    it.each(hostileNames)('checkForUpdateFor rejects %j before calling checkForUpdateOf', async (name) => {
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.checkForUpdateFor(name)).rejects.toThrow(/invalid npm package name/i)
      expect(checkForUpdateOf).not.toHaveBeenCalled()
    })

    it('checkForUpdateFor delegates valid package names to checkForUpdateOf', async () => {
      const info = { name: 'nuxt', current: '3.15.0', latest: '3.16.0', needsUpdate: true }
      vi.mocked(checkForUpdateOf).mockResolvedValue(info)
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await expect(rpc.checkForUpdateFor('nuxt')).resolves.toEqual(info)
      expect(checkForUpdateOf).toHaveBeenCalledTimes(1)
      expect(checkForUpdateOf).toHaveBeenCalledWith('nuxt', undefined, expect.anything())
    })
  })

  describe('lifecycle script hardening', () => {
    it.each(['npm', 'yarn', 'bun'] as const)('passes --ignore-scripts on install, update, and uninstall for %s', async (agent) => {
      mockDetectedAgent(agent)
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      for (const command of ['install', 'update', 'uninstall'] as const) {
        const args = await rpc.getNpmCommand(command, '@nuxt/eslint')
        expect(args).toBeDefined()
        expect(args).toContain('--ignore-scripts')
      }
    })

    it('passes --ignore-scripts on pnpm install/update and sets pnpm/npm ignore-scripts env on pnpm uninstall', async () => {
      mockDetectedAgent('pnpm')
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      for (const command of ['install', 'update'] as const) {
        const args = await rpc.getNpmCommand(command, '@nuxt/eslint')
        expect(args).toContain('--ignore-scripts')
      }

      const uninstallArgs = await rpc.getNpmCommand('uninstall', '@nuxt/eslint')
      expect(uninstallArgs).toBeDefined()
      expect(uninstallArgs).not.toContain('--ignore-scripts')

      await rpc.runNpmCommand(VALID_TOKEN, 'uninstall', '@nuxt/eslint')
      expect(startSubprocess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: 'pnpm',
          env: { pnpm_config_ignore_scripts: 'true', npm_config_ignore_scripts: 'true' },
        }),
        expect.objectContaining({
          id: 'npm:uninstall:@nuxt/eslint',
        }),
      )

      await rpc.uninstallNuxtModule(VALID_TOKEN, '@nuxt/eslint', false)
      expect(startSubprocess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: 'pnpm',
          env: { pnpm_config_ignore_scripts: 'true', npm_config_ignore_scripts: 'true' },
        }),
        expect.objectContaining({
          id: 'nuxt:remove-module:@nuxt/eslint',
        }),
      )

      await rpc.runNpmCommand(VALID_TOKEN, 'install', '@nuxt/eslint')
      const installOpts = vi.mocked(startSubprocess).mock.lastCall?.[0]
      expect(installOpts?.args).toContain('--ignore-scripts')
      expect(installOpts?.env).toBeUndefined()
    })

    it('omits --ignore-scripts for deno commands', async () => {
      mockDetectedAgent('deno')
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      for (const command of ['install', 'update', 'uninstall'] as const) {
        const args = await rpc.getNpmCommand(command, '@nuxt/eslint')
        expect(args).toBeDefined()
        expect(args?.[0]).toBe('deno')
        expect(args).not.toContain('--ignore-scripts')
      }

      await rpc.runNpmCommand(VALID_TOKEN, 'uninstall', '@nuxt/eslint')
      const execaOpts = vi.mocked(startSubprocess).mock.lastCall?.[0]
      expect(execaOpts?.command).toBe('deno')
      expect(execaOpts?.args).not.toContain('--ignore-scripts')
      expect(execaOpts?.env).toBeUndefined()
    })

    it('omits --ignore-scripts for yarn@berry local commands and sets YARN_ENABLE_SCRIPTS=0 in subprocess env', async () => {
      mockDetectedAgent('yarn@berry')
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      for (const command of ['install', 'update', 'uninstall'] as const) {
        const args = await rpc.getNpmCommand(command, '@nuxt/eslint')
        expect(args).toBeDefined()
        expect(args).not.toContain('--ignore-scripts')
      }

      await rpc.runNpmCommand(VALID_TOKEN, 'uninstall', '@nuxt/eslint')
      expect(startSubprocess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: 'yarn',
          env: { YARN_ENABLE_SCRIPTS: '0' },
        }),
        expect.objectContaining({
          id: 'npm:uninstall:@nuxt/eslint',
        }),
      )
      expect(vi.mocked(startSubprocess).mock.lastCall?.[0]).not.toHaveProperty('extendEnv', false)

      await rpc.installNuxtModule(VALID_TOKEN, '@nuxt/image', false)
      expect(startSubprocess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: 'yarn',
          env: { YARN_ENABLE_SCRIPTS: '0' },
        }),
        expect.objectContaining({
          id: 'nuxt:add-module:@nuxt/image',
        }),
      )

      await rpc.uninstallNuxtModule(VALID_TOKEN, '@nuxt/eslint', false)
      expect(startSubprocess).toHaveBeenLastCalledWith(
        expect.objectContaining({
          command: 'yarn',
          env: { YARN_ENABLE_SCRIPTS: '0' },
        }),
        expect.objectContaining({
          id: 'nuxt:remove-module:@nuxt/eslint',
        }),
      )
    })

    it('passes --ignore-scripts when yarn@berry global commands resolve to npm', async () => {
      mockDetectedAgent('yarn@berry')
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      for (const command of ['install', 'update', 'uninstall'] as const) {
        const args = await rpc.getNpmCommand(command, '@nuxt/devtools', { global: true })
        expect(args?.[0]).toBe('npm')
        expect(args).toContain('--ignore-scripts')
      }

      await rpc.runNpmCommand(VALID_TOKEN, 'update', '@nuxt/devtools', { global: true })
      const execaOpts = vi.mocked(startSubprocess).mock.lastCall?.[0]
      expect(execaOpts?.command).toBe('npm')
      expect(execaOpts?.args).toContain('--ignore-scripts')
      expect(execaOpts?.env).toBeUndefined()
    })

    it('does not override subprocess env for npm commands', async () => {
      mockDetectedAgent('npm')
      const { rpc } = createNpmRPC(rootDir, nuxtConfigFile)

      await rpc.runNpmCommand(VALID_TOKEN, 'uninstall', '@nuxt/eslint')
      const execaOpts = vi.mocked(startSubprocess).mock.lastCall?.[0]
      expect(execaOpts?.args).toContain('--ignore-scripts')
      expect(execaOpts?.env).toBeUndefined()
    })
  })
})
