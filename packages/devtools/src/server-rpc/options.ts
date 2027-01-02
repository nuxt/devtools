import type { NuxtDevToolsOptions, NuxtDevtoolsServerContext, ServerFunctions } from '../types'
import { createDefaultTabOptions } from '../constant'
import { normalizeEditorSetting } from '../utils/editor'
import { clearLocalOptions, readLocalOptions, writeLocalOptions } from '../utils/local-options'

let options: NuxtDevToolsOptions | undefined

export function getOptions() {
  return options
}

function assertValidTab(tab: unknown, defaults: NuxtDevToolsOptions): asserts tab is keyof NuxtDevToolsOptions {
  if (typeof tab !== 'string' || !Object.hasOwn(defaults, tab)) {
    throw new Error(`[Nuxt DevTools] Invalid options tab: ${typeof tab === 'string'
      ? JSON.stringify(tab)
      : typeof tab}`)
  }
}

function pickKnownTabKeys<T extends keyof NuxtDevToolsOptions>(
  tab: T,
  defaults: NuxtDevToolsOptions[T],
  input: unknown,
): Partial<NuxtDevToolsOptions[T]> {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new Error(`[Nuxt DevTools] Invalid settings payload for tab ${JSON.stringify(tab)}`)

  const sanitized: Record<string, unknown> = {}
  const record = input as Record<string, unknown>
  for (const key of Object.keys(defaults)) {
    if (Object.hasOwn(record, key))
      sanitized[key] = record[key]
  }

  if (tab === 'behavior' && Object.hasOwn(sanitized, 'openInEditor'))
    sanitized.openInEditor = normalizeEditorSetting(sanitized.openInEditor)

  return sanitized as Partial<NuxtDevToolsOptions[T]>
}

export function setupOptionsRPC({ nuxt }: NuxtDevtoolsServerContext) {
  const hasReadOnce = new Set<keyof NuxtDevToolsOptions>()

  async function getOptions<T extends keyof NuxtDevToolsOptions>(tab: T): Promise<NuxtDevToolsOptions[T]> {
    const defaults = createDefaultTabOptions()
    assertValidTab(tab, defaults)
    // `createDefaultTabOptions()` always returns a brand-new object graph, so
    // this can never alias (or leak mutations back into) another instance's
    // defaults the way sharing a single module-level constant used to.
    if (!options)
      options = defaults
    if (!hasReadOnce.has(tab))
      await read(tab)

    return options[tab]
  }

  async function read<T extends keyof NuxtDevToolsOptions>(tab: T) {
    // Source defaults fresh from `createDefaultTabOptions()` rather than the
    // cached `options![tab]`, so a dynamic default set after the cache was
    // first created — e.g. `serverTasks.enabled` toggled by Nitro's `tasks`
    // feature — is still honored the first time this tab is actually read.
    const tabDefaults = createDefaultTabOptions()[tab]
    const loaded = await readLocalOptions<NuxtDevToolsOptions[T]>(tabDefaults, {
      root: nuxt.options.rootDir,
      key: tab !== 'ui' && tab,
    })
    const sanitized: Record<string, unknown> = { ...tabDefaults }
    const record = loaded as Record<string, unknown>
    for (const key of Object.keys(tabDefaults)) {
      if (!Object.hasOwn(record, key))
        continue
      if (tab === 'behavior' && key === 'openInEditor') {
        try {
          sanitized[key] = normalizeEditorSetting(record[key])
        }
        catch {
          sanitized[key] = undefined
        }
      }
      else {
        sanitized[key] = record[key]
      }
    }
    options![tab] = sanitized as NuxtDevToolsOptions[T]
    hasReadOnce.add(tab)
    return options
  }

  getOptions('ui')

  async function clearOptions() {
    options = undefined
    hasReadOnce.clear()
    await clearLocalOptions({
      root: nuxt.options.rootDir,
    })
  }

  return {
    async updateOptions(tab, _settings) {
      const defaults = createDefaultTabOptions()
      assertValidTab(tab, defaults)
      const sanitized = pickKnownTabKeys(tab, defaults[tab], _settings)
      const settings = await getOptions(tab)
      Object.assign(settings, sanitized)
      await writeLocalOptions(
        { ...settings },
        {
          root: nuxt.options.rootDir,
          key: tab !== 'ui' && tab,
        },
      )
      nuxt.callHook('builder:generateApp', {
        filter(template) {
          return template.filename.includes('devtools/settings.js')
        },
      })
    },
    getOptions,
    clearOptions,
  } satisfies Partial<ServerFunctions>
}
