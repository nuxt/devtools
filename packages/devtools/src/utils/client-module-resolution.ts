import type { ViteDevToolsNodeContext } from '@vitejs/devtools-kit'
import type { Nuxt } from 'nuxt/schema'
import type { ResolvedConfig } from 'vite'
import { cleanDoubleSlashes, joinURL, withLeadingSlash, withTrailingSlash } from 'devframe/utils/url'

const CLIENT_MODULE_RESOLUTION_TEMPLATE = '/@id/{specifier}'
const DEFAULT_BUILD_ASSETS_DIR = '/_nuxt/'
const PROTOCOL_RE = /^[\w+.-]{2,}:\/\//
const RELATIVE_PREFIX_RE = /^\.(?:\/+|$)/

export interface ClientModuleResolutionOptions {
  baseURL?: string
  buildAssetsDir?: string
  viteBase?: string
  viteServerBase?: string
}

type ViteConfigLike = Partial<Pick<ResolvedConfig, 'base'>> & {
  server?: (Partial<ResolvedConfig['server']> & { base?: string })
}

function normalizeBasePath(input: string): string {
  const value = input.trim()
  if (!value)
    return '/'
  if (PROTOCOL_RE.test(value)) {
    try {
      return withTrailingSlash(cleanDoubleSlashes(withLeadingSlash(new URL(value).pathname || '/')))
    }
    catch {
      return '/'
    }
  }
  const stripped = value.replace(RELATIVE_PREFIX_RE, '/')
  return withTrailingSlash(cleanDoubleSlashes(withLeadingSlash(stripped)))
}

/**
 * Build the `ConnectionMeta.configs.dock.clientModuleResolution` URL template
 * (`<viteBase>@id/{specifier}`) so bare-specifier dock client scripts (such as
 * `vite-plugin-vue-tracer/client/vite-devtools`) load through Nuxt's mounted
 * Vite dev server rather than falling through to the Nuxt page router at `/`.
 */
export function resolveClientModuleResolution(options: ClientModuleResolutionOptions = {}): string {
  const explicitBase = options.viteServerBase?.trim() || options.viteBase?.trim()
  if (explicitBase)
    return joinURL(normalizeBasePath(explicitBase), CLIENT_MODULE_RESOLUTION_TEMPLATE)

  const baseURL = normalizeBasePath(options.baseURL || '/')
  const rawAssetsDir = options.buildAssetsDir ?? DEFAULT_BUILD_ASSETS_DIR
  const assetsDir = rawAssetsDir.trim().replace(RELATIVE_PREFIX_RE, '/')
  const effectiveBase = normalizeBasePath(joinURL(baseURL, assetsDir))
  return joinURL(effectiveBase, CLIENT_MODULE_RESOLUTION_TEMPLATE)
}

export function applyClientModuleResolution(
  ctx: Pick<ViteDevToolsNodeContext, 'viteConfig'> & { staticConfig?: ViteDevToolsNodeContext['staticConfig'] },
  nuxt: Pick<Nuxt, 'options'>,
  viteConfig?: ViteConfigLike,
): string {
  const activeViteConfig = (viteConfig ?? ctx.viteConfig) as ViteConfigLike | undefined
  const userViteConfig = nuxt.options.vite as ViteConfigLike | undefined
  const clientModuleResolution = resolveClientModuleResolution({
    baseURL: nuxt.options.app.baseURL,
    buildAssetsDir: nuxt.options.app.buildAssetsDir,
    viteBase: activeViteConfig?.base || userViteConfig?.base,
    viteServerBase: activeViteConfig?.server?.base || userViteConfig?.server?.base,
  })
  ctx.staticConfig ||= {}
  ctx.staticConfig.dock = {
    ...ctx.staticConfig.dock,
    clientModuleResolution,
  }
  return clientModuleResolution
}
