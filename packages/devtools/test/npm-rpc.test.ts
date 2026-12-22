import type { NuxtDevtoolsServerContext } from '../src/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertValidNpmCommand,
  assertValidNpmPackageName,
  isValidNpmPackageName,
  setupNpmRPC,
} from '../src/server-rpc/npm'

const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  checkForUpdateOf: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}))

vi.mock('package-manager-detector/detect', () => ({
  detect: mocks.detect,
}))

vi.mock('../src/npm', () => ({
  checkForUpdateOf: mocks.checkForUpdateOf,
}))

vi.mock('node:fs/promises', () => ({
  default: {
    readFile: mocks.readFile,
    writeFile: mocks.writeFile,
  },
}))

const validPackageNames = [
  'nuxt',
  'a',
  'socket.io',
  'lodash_es',
  'vue-router',
  '0-pkg.v1_2',
  '@nuxt/devtools',
  '@a/b',
  '@nuxtjs/tailwindcss',
  '@scope.1/pkg_2-3.4',
  'a'.repeat(214),
]

const invalidPackageNames: unknown[] = [
  // Protocols
  'file:///tmp/evil',
  'file:./evil',
  'http://evil.example/pkg.tgz',
  'https://evil.example/pkg.tgz',
  'git+https://github.com/user/repo.git',
  'npm:evil',
  'github:user/repo',
  'workspace:*',
  // Aliases & version specifiers
  'nuxt@npm:evil',
  'nuxt@1.0.0',
  'nuxt@latest',
  '@nuxt/devtools@latest',
  '@nuxt/devtools@npm:evil',
  // CLI flags
  '--registry=https://evil.example',
  '-D',
  '--ignore-scripts',
  // Path traversal & invalid slashes
  '../evil',
  './evil',
  '/etc/passwd',
  '@scope/../evil',
  'foo..bar',
  '@scope/pkg..name',
  'foo/bar',
  '@scope/pkg/sub',
  '@scope/',
  '@/',
  // Case, empty, length
  'Nuxt',
  '@Nuxt/devtools',
  '',
  'a'.repeat(215),
  // Whitespace & control characters
  ' nuxt',
  'nuxt ',
  'nuxt --flag',
  'nuxt\n--flag',
  'nuxt\r\n',
  'nuxt\t',
  'nuxt\0',
  // Non-strings
  null,
  undefined,
  123,
  true,
  {},
  [],
  Object.create(null),
]

const invalidCommands: unknown[] = [
  'exec',
  'run',
  'add',
  'remove',
  'install --registry=https://evil.example',
  '',
  null,
  undefined,
  123,
  {},
]

function createFakeContext() {
  const startChildProcess = vi.fn(async () => ({
    getResult: async () => ({
      stdout: '',
      stderr: '',
      exitCode: 0,
    }),
  }))
  const notify = vi.fn()
  const ctx = {
    nuxt: {
      options: {
        rootDir: '/mock/project',
        _nuxtConfigFile: '/mock/project/nuxt.config.ts',
      },
    },
    devtoolsKit: {
      terminals: {
        startChildProcess,
      },
    },
    notify,
  } as unknown as NuxtDevtoolsServerContext

  return { ctx, startChildProcess, notify }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.detect.mockResolvedValue({ name: 'pnpm', agent: 'pnpm', version: '10.0.0' })
  mocks.checkForUpdateOf.mockResolvedValue({
    name: 'nuxt',
    current: '4.0.0',
    latest: '4.1.0',
    needsUpdate: true,
  })
  mocks.readFile.mockResolvedValue('export default defineNuxtConfig({ modules: [\n  \'@nuxt/image\',\n] })\n')
  mocks.writeFile.mockResolvedValue(undefined)
})

describe('npm package name validation', () => {
  it.each(validPackageNames)('accepts valid bare package name %s', (name) => {
    expect(isValidNpmPackageName(name)).toBe(true)
    expect(() => assertValidNpmPackageName(name)).not.toThrow()
  })

  it.each(invalidPackageNames)('rejects invalid package name %p', (name) => {
    expect(isValidNpmPackageName(name)).toBe(false)
    expect(() => assertValidNpmPackageName(name)).toThrow(/Invalid npm package name/)
  })
})

describe('npm command validation', () => {
  it.each(['install', 'update', 'uninstall'] as const)('accepts allowed command %s', (command) => {
    expect(() => assertValidNpmCommand(command)).not.toThrow()
  })

  it.each(invalidCommands)('rejects invalid command %p', (command) => {
    expect(() => assertValidNpmCommand(command)).toThrow(/Invalid npm command/)
  })
})

describe('npm RPC input validation', () => {
  it.each(invalidPackageNames)('rejects invalid package name %p across all 5 RPCs without side effects', async (badName) => {
    const { ctx, startChildProcess } = createFakeContext()
    const rpc = setupNpmRPC(ctx)

    await expect(rpc.getNpmCommand('install', badName as any)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.runNpmCommand('install', badName as any)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.installNuxtModule(badName as any, true)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.installNuxtModule(badName as any, false)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.uninstallNuxtModule(badName as any, true)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.uninstallNuxtModule(badName as any, false)).rejects.toThrow(/Invalid npm package name/)
    await expect(rpc.checkForUpdateFor(badName as any)).rejects.toThrow(/Invalid npm package name/)

    expect(mocks.detect).not.toHaveBeenCalled()
    expect(mocks.checkForUpdateOf).not.toHaveBeenCalled()
    expect(mocks.readFile).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(startChildProcess).not.toHaveBeenCalled()
  })

  it.each(invalidCommands)('rejects invalid command %p in getNpmCommand and runNpmCommand', async (badCommand) => {
    const { ctx, startChildProcess } = createFakeContext()
    const rpc = setupNpmRPC(ctx)

    await expect(rpc.getNpmCommand(badCommand as any, 'nuxt')).rejects.toThrow(/Invalid npm command/)
    await expect(rpc.runNpmCommand(badCommand as any, 'nuxt')).rejects.toThrow(/Invalid npm command/)

    expect(mocks.detect).not.toHaveBeenCalled()
    expect(startChildProcess).not.toHaveBeenCalled()
  })
})

describe('npm RPC script hardening', () => {
  it('passes --ignore-scripts on install, update, and uninstall for npm, bun, yarn v1, and default fallback', async () => {
    for (const [agent, expected] of [
      [
        null,
        {
          install: [
            'npm',
            'install',
            '@nuxt/image@latest',
            '-D',
            '--ignore-scripts',
          ],
          update: [
            'npm',
            'install',
            '@nuxt/image@latest',
            '--ignore-scripts',
          ],
          uninstall: [
            'npm',
            'uninstall',
            '@nuxt/image',
            '--ignore-scripts',
          ],
        },
      ],
      [
        { name: 'npm', agent: 'npm', version: '10.0.0' },
        {
          install: [
            'npm',
            'install',
            '@nuxt/image@latest',
            '-D',
            '--ignore-scripts',
          ],
          update: [
            'npm',
            'install',
            '@nuxt/image@latest',
            '--ignore-scripts',
          ],
          uninstall: [
            'npm',
            'uninstall',
            '@nuxt/image',
            '--ignore-scripts',
          ],
        },
      ],
      [
        { name: 'bun', agent: 'bun', version: '1.2.0' },
        {
          install: [
            'bun',
            'add',
            '@nuxt/image@latest',
            '-D',
            '--ignore-scripts',
          ],
          update: [
            'bun',
            'add',
            '@nuxt/image@latest',
            '--ignore-scripts',
          ],
          uninstall: [
            'bun',
            'remove',
            '@nuxt/image',
            '--ignore-scripts',
          ],
        },
      ],
      [
        { name: 'yarn', agent: 'yarn', version: '1.22.22' },
        {
          install: [
            'yarn',
            'add',
            '@nuxt/image@latest',
            '-D',
            '--ignore-scripts',
          ],
          update: [
            'yarn',
            'add',
            '@nuxt/image@latest',
            '--ignore-scripts',
          ],
          uninstall: [
            'yarn',
            'remove',
            '@nuxt/image',
            '--ignore-scripts',
          ],
        },
      ],
    ] as const) {
      mocks.detect.mockResolvedValueOnce(agent)
      const { ctx, startChildProcess } = createFakeContext()
      const rpc = setupNpmRPC(ctx)

      expect(await rpc.getNpmCommand('install', '@nuxt/image', { dev: true })).toEqual(expected.install)
      expect(await rpc.getNpmCommand('update', '@nuxt/image', { dev: false })).toEqual(expected.update)
      expect(await rpc.getNpmCommand('uninstall', '@nuxt/image')).toEqual(expected.uninstall)

      await rpc.runNpmCommand('uninstall', '@nuxt/image')
      expect(startChildProcess).toHaveBeenCalledWith(
        {
          command: expected.uninstall[0],
          args: expected.uninstall.slice(1),
        },
        expect.objectContaining({ title: 'uninstall @nuxt/image' }),
      )
    }
  })

  it('omits --ignore-scripts on pnpm remove and disables scripts via env for pnpm', async () => {
    mocks.detect.mockResolvedValueOnce({ name: 'pnpm', agent: 'pnpm', version: '11.0.0' })
    const { ctx, startChildProcess } = createFakeContext()
    const rpc = setupNpmRPC(ctx)
    const pnpmEnv = {
      npm_config_ignore_scripts: 'true',
      PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
    }

    expect(await rpc.getNpmCommand('install', '@nuxt/image', { dev: true })).toEqual([
      'pnpm',
      'add',
      '@nuxt/image@latest',
      '-D',
      '--ignore-scripts',
    ])
    expect(await rpc.getNpmCommand('update', '@nuxt/image', { dev: false })).toEqual([
      'pnpm',
      'add',
      '@nuxt/image@latest',
      '--ignore-scripts',
    ])
    expect(await rpc.getNpmCommand('uninstall', '@nuxt/image')).toEqual(['pnpm', 'remove', '@nuxt/image'])

    await rpc.runNpmCommand('uninstall', '@nuxt/image')
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'pnpm',
        args: ['remove', '@nuxt/image'],
        env: pnpmEnv,
      },
      expect.objectContaining({ title: 'uninstall @nuxt/image' }),
    )

    await rpc.installNuxtModule('@nuxt/fonts', false)
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'pnpm',
        args: [
          'add',
          '@nuxt/fonts@latest',
          '-D',
          '--ignore-scripts',
        ],
        env: pnpmEnv,
      },
      expect.objectContaining({ title: 'Install @nuxt/fonts' }),
    )

    await rpc.uninstallNuxtModule('@nuxt/image', false)
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'pnpm',
        args: ['remove', '@nuxt/image'],
        env: pnpmEnv,
      },
      expect.objectContaining({ title: 'Uninstall @nuxt/image' }),
    )
  })

  it('omits --ignore-scripts for deno', async () => {
    mocks.detect.mockResolvedValueOnce({ name: 'deno', agent: 'deno', version: '2.0.0' })
    const { ctx, startChildProcess } = createFakeContext()
    const rpc = setupNpmRPC(ctx)

    expect(await rpc.getNpmCommand('install', '@nuxt/image', { dev: true })).toEqual([
      'deno',
      'add',
      '@nuxt/image@latest',
      '-D',
    ])
    expect(await rpc.getNpmCommand('update', '@nuxt/image', { dev: false })).toEqual(['deno', 'add', '@nuxt/image@latest'])
    expect(await rpc.getNpmCommand('uninstall', '@nuxt/image')).toEqual(['deno', 'remove', '@nuxt/image'])

    await rpc.runNpmCommand('uninstall', '@nuxt/image')
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'deno',
        args: ['remove', '@nuxt/image'],
      },
      expect.objectContaining({ title: 'uninstall @nuxt/image' }),
    )
  })

  it.each([
    { name: 'yarn', agent: 'yarn@berry', version: '4.5.0' },
    { name: 'yarn', agent: 'yarn@berry', version: undefined },
  ])('disables scripts via YARN_ENABLE_SCRIPTS=0 for Yarn Berry (%j)', async (agent) => {
    mocks.detect.mockResolvedValueOnce(agent)
    const { ctx, startChildProcess } = createFakeContext()
    const rpc = setupNpmRPC(ctx)

    expect(await rpc.getNpmCommand('install', '@nuxt/image')).toEqual([
      'yarn',
      'add',
      '@nuxt/image@latest',
      '-D',
    ])
    expect(await rpc.getNpmCommand('update', '@nuxt/image', { dev: false })).toEqual(['yarn', 'add', '@nuxt/image@latest'])
    expect(await rpc.getNpmCommand('uninstall', '@nuxt/image')).toEqual(['yarn', 'remove', '@nuxt/image'])

    await rpc.runNpmCommand('update', '@nuxt/image')
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'yarn',
        args: ['add', '@nuxt/image@latest', '-D'],
        env: { YARN_ENABLE_SCRIPTS: '0' },
      },
      expect.objectContaining({ title: 'update @nuxt/image' }),
    )

    await rpc.installNuxtModule('@nuxt/fonts', false)
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'yarn',
        args: ['add', '@nuxt/fonts@latest', '-D'],
        env: { YARN_ENABLE_SCRIPTS: '0' },
      },
      expect.objectContaining({ title: 'Install @nuxt/fonts' }),
    )

    await rpc.uninstallNuxtModule('@nuxt/image', false)
    expect(startChildProcess).toHaveBeenLastCalledWith(
      {
        command: 'yarn',
        args: ['remove', '@nuxt/image'],
        env: { YARN_ENABLE_SCRIPTS: '0' },
      },
      expect.objectContaining({ title: 'Uninstall @nuxt/image' }),
    )
  })
})
