import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const os = vi.hoisted(() => ({ platform: 'linux' as NodeJS.Platform }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    platform: () => os.platform,
  }
})

const { clearLocalOptions, getLegacyOptionsDir, getOptionsDir, readLocalOptions, writeLocalOptions } = await import('../src/utils/local-options')

const root = '/projects/my-app'
const defaults = { theme: 'light', count: 0 }

let tmp: string
let home: string
let xdg: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nuxt-devtools-options-'))
  home = join(tmp, 'home')
  xdg = join(tmp, 'xdg')
  os.platform = 'linux'
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('XDG_CONFIG_HOME', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(tmp, { recursive: true, force: true })
})

describe('getOptionsDir', () => {
  it('uses ~/.config/nuxt/devtools when XDG_CONFIG_HOME is unset', () => {
    expect(getOptionsDir()).toBe(join(home, '.config/nuxt/devtools'))
    expect(getLegacyOptionsDir()).toBe(join(home, '.nuxt/devtools'))
  })

  it('uses $XDG_CONFIG_HOME/nuxt/devtools when XDG_CONFIG_HOME is set', () => {
    vi.stubEnv('XDG_CONFIG_HOME', xdg)
    expect(getOptionsDir()).toBe(join(xdg, 'nuxt/devtools'))
    expect(getLegacyOptionsDir()).toBe(join(xdg, '.nuxt/devtools'))
  })

  it('keeps ~/.nuxt/devtools on macOS when XDG_CONFIG_HOME is unset', () => {
    os.platform = 'darwin'
    expect(getOptionsDir()).toBe(join(home, '.nuxt/devtools'))
  })

  it('respects XDG_CONFIG_HOME on macOS and Windows when explicitly set', () => {
    vi.stubEnv('XDG_CONFIG_HOME', xdg)
    os.platform = 'darwin'
    expect(getOptionsDir()).toBe(join(xdg, 'nuxt/devtools'))
    os.platform = 'win32'
    expect(getOptionsDir()).toBe(join(xdg, 'nuxt/devtools'))
  })
})

describe.each([
  [
    'unset',
    () => {},
    () => join(home, '.config/nuxt/devtools'),
    () => join(home, '.nuxt/devtools'),
  ],
  [
    'set',
    () => vi.stubEnv('XDG_CONFIG_HOME', xdg),
    () => join(xdg, 'nuxt/devtools'),
    () => join(xdg, '.nuxt/devtools'),
  ],
] as const)('local options with XDG_CONFIG_HOME %s', (_, setup, newDir, legacyDir) => {
  beforeEach(() => setup())

  async function moveToLegacy(settings: object) {
    // Write through the API, then move the file to the legacy folder
    await writeLocalOptions(settings, { root })
    const file = onlyFile(newDir())
    mkdirSync(legacyDir(), { recursive: true })
    writeFileSync(join(legacyDir(), file), readFileSync(join(newDir(), file)))
    rmSync(join(newDir(), file))
    return file
  }

  it('writes to and reads from the new folder', async () => {
    await writeLocalOptions({ ...defaults, count: 1 }, { root })
    expect(onlyFile(newDir())).toMatch(/\.json$/)
    expect(existsSync(legacyDir())).toBe(false)
    expect(await readLocalOptions(defaults, { root })).toEqual({ ...defaults, count: 1 })
  })

  it('falls back to the legacy folder and writes to the new folder', async () => {
    const file = await moveToLegacy({ ...defaults, count: 2 })
    expect(await readLocalOptions(defaults, { root })).toEqual({ ...defaults, count: 2 })

    await writeLocalOptions({ ...defaults, count: 3 }, { root })
    expect(existsSync(join(newDir(), file))).toBe(true)
    expect(await readLocalOptions(defaults, { root })).toEqual({ ...defaults, count: 3 })
  })

  it('prefers the new folder over the legacy folder', async () => {
    await moveToLegacy({ ...defaults, count: 4 })
    await writeLocalOptions({ ...defaults, count: 5 }, { root })
    expect(await readLocalOptions(defaults, { root })).toEqual({ ...defaults, count: 5 })
  })

  it('clears both the new and the legacy file', async () => {
    await moveToLegacy({ ...defaults, count: 6 })
    await writeLocalOptions({ ...defaults, count: 7 }, { root })
    await clearLocalOptions({ root })
    expect(await readLocalOptions(defaults, { root })).toEqual(defaults)
  })
})

describe('getDevAuthToken', () => {
  it('reuses the legacy token and saves it to the new folder', async () => {
    mkdirSync(join(home, '.nuxt/devtools'), { recursive: true })
    writeFileSync(join(home, '.nuxt/devtools/dev-auth-token.txt'), 'legacy-token')

    vi.resetModules()
    const { getDevAuthToken } = await import('../src/dev-auth')
    expect(await getDevAuthToken()).toBe('legacy-token')
    expect(readFileSync(join(home, '.config/nuxt/devtools/dev-auth-token.txt'), 'utf-8')).toBe('legacy-token')
  })
})

function onlyFile(dir: string) {
  const files = readdirSync(dir)
  expect(files).toHaveLength(1)
  return files[0]!
}
