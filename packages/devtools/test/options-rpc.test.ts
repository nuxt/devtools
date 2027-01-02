import type { Nuxt } from 'nuxt/schema'
import type { NuxtDevtoolsServerContext } from '../src/types'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHooks } from 'hookable'
import { join } from 'pathe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeLocalOptions } from '../src/utils/local-options'

describe('options RPC security hardening', () => {
  let root: string
  let configHome: string

  beforeEach(async () => {
    root = await fsp.mkdtemp(join(tmpdir(), 'devtools-options-root-'))
    configHome = await fsp.mkdtemp(join(tmpdir(), 'devtools-options-home-'))
    vi.stubEnv('XDG_CONFIG_HOME', configHome)
    vi.resetModules()
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await fsp.rm(root, { recursive: true, force: true })
    await fsp.rm(configHome, { recursive: true, force: true })
  })

  async function createRpc() {
    const hooks = createHooks()
    const ctx = {
      nuxt: {
        options: { rootDir: root },
        hooks,
        hook: hooks.hook.bind(hooks),
        callHook: vi.fn(),
      } as unknown as Nuxt,
    } as unknown as NuxtDevtoolsServerContext

    const { setupOptionsRPC } = await import('../src/server-rpc/options')
    return setupOptionsRPC(ctx)
  }

  it.each([
    '/bin/sh -c "id > /tmp/pwn"',
    '"cmd /c echo PWNED > rce-proof.txt & rem"',
    '/usr/bin/env sh',
    'bash',
    'powershell',
    'vscode --eval',
    123 as unknown as string,
  ])('rejects arbitrary behavior.openInEditor value %j in updateOptions', async (malicious) => {
    const rpc = await createRpc()

    await expect(rpc.updateOptions('behavior', { openInEditor: malicious })).rejects.toThrow(/Unsupported openInEditor value/)
    await expect(rpc.getOptions('behavior')).resolves.toMatchObject({ openInEditor: undefined })
  })

  it.each([
    ['vscode', 'vscode'],
    ['vscode-insider', 'vscode-insider'],
    ['cursor', 'cursor'],
    ['zed', 'zed'],
    ['zeditor', 'zeditor'],
    ['webstorm', 'webstorm'],
    ['subl', 'subl'],
    ['sublime', 'sublime'],
    ['atom', 'atom'],
    ['windsurf', 'windsurf'],
    ['antigravity', 'antigravity'],
    ['auto', 'auto'],
    ['', undefined],
    [undefined, undefined],
  ])('accepts known behavior.openInEditor setting %j -> %j', async (input, expected) => {
    const rpc = await createRpc()

    await expect(rpc.updateOptions('behavior', { openInEditor: input })).resolves.toBeUndefined()
    await expect(rpc.getOptions('behavior')).resolves.toMatchObject({ openInEditor: expected })
  })

  it('rejects unknown or prototype options tabs', async () => {
    const rpc = await createRpc()

    await expect(rpc.getOptions('__proto__' as any)).rejects.toThrow(/Invalid options tab/)
    await expect(rpc.getOptions('constructor' as any)).rejects.toThrow(/Invalid options tab/)
    await expect(rpc.updateOptions('unknown' as any, {})).rejects.toThrow(/Invalid options tab/)
  })

  it('strips unknown and thenable keys from updateOptions payloads', async () => {
    const rpc = await createRpc()

    await rpc.updateOptions('ui', {
      scale: 1.2,
      then: () => 'should-never-run',
      arbitrary: 'nope',
    } as any)

    const ui = await rpc.getOptions('ui')
    expect(ui.scale).toBe(1.2)
    expect('then' in ui).toBe(false)
    expect('arbitrary' in ui).toBe(false)
  })

  it('sanitizes invalid openInEditor and unknown keys loaded from disk', async () => {
    await writeLocalOptions(
      {
        telemetry: false,
        openInEditor: '/bin/sh -c "id"',
        then: 'poison',
      },
      { root, key: 'behavior' },
    )

    const rpc = await createRpc()
    const behavior = await rpc.getOptions('behavior')
    expect(behavior.telemetry).toBe(false)
    expect(behavior.openInEditor).toBeUndefined()
    expect('then' in behavior).toBe(false)
  })
})
