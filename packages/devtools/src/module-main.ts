import type { PluginWithDevTools, ViteDevToolsNodeContext } from '@vitejs/devtools-kit'
import type { DevToolsConfig } from '@vitejs/devtools/config'
import type { StaticAssetsSource } from 'devframe'
import type { Nuxt } from 'nuxt/schema'
import type { Plugin } from 'vite'
import type { ModuleOptions, NuxtDevToolsOptions } from './types'
import type { AnyNitroConfig } from './utils/nitro-compat'
import os from 'node:os'
import { deprecate, NUXT_DEVTOOLS_GROUP_ID } from '@nuxt/devtools-kit'
import { addImports, addPlugin, addTemplate, addVitePlugin, extendViteConfig, logger } from '@nuxt/kit'
import { colors } from 'consola/utils'
import { serveStaticNodeMiddleware } from 'devframe/utils/serve-static'
import { resolvePath } from 'mlly'
import { join, resolve } from 'pathe'
import { isGreaterThanOrEqual } from 'verkit'
import { searchForWorkspaceRoot, version as viteVersion } from 'vite'
import { peerDependencies, version } from '../package.json'
import { createTerminalAuthBanner } from './auth-banner'
import { NUXT_DEVTOOLS_WORDMARK, NUXT_LOGO } from './branding'
import { createDefaultTabOptions, setServerTasksEnabledByDefault } from './constant'
import { packageDir, runtimeDir } from './dirs'
import { setupRPC } from './server-rpc'
import { skipInSSR } from './server-rpc/skip-in-ssr'
import { applyClientModuleResolution } from './utils/client-module-resolution'
import { createDevListenerPlugin } from './utils/dev-listener'
import { readLocalOptions } from './utils/local-options'
import { resolveSetupMode } from './utils/setup-mode'

const MULTIPLE_SLASHES_RE = /\/+/g

// Vite DevTools 0.5's embedded client is served by the hub as an external
// `embedded.js` script (see `runtime/plugins/vite-devtools.client`), so it
// is no longer a bundler-resolved `@vitejs/devtools/client/inject` import to
// pre-bundle here.
const OPTIMIZE_DEPS = [
  '@vitejs/devtools-kit/client',
  'error-stack-parser-es',
  'vite-plugin-vue-devtools/client',
  'vite-plugin-vue-tracer/client/overlay',
]

/**
 * The published package holding the built client UI, version-locked to this
 * package and declared as an optional peer dependency. Served as devframe
 * remote assets: a locally installed copy wins (zero network — the monorepo
 * and air-gapped installs), then the on-disk cache, then a CDN mirror of npm.
 */
const ASSETS_PACKAGE = '@nuxt/devtools-assets'

/**
 * Resolve the `StaticAssetsSource` for the client UI.
 *
 * Nightly releases rename workspace packages through `npm:<name>-nightly@<v>`
 * alias ranges (see `scripts/bump-nightly.ts`), so the real assets package
 * name is read back from our own peer-dependency entry — a nightly build then
 * fetches its matching nightly assets.
 */
function resolveClientAssetsSource(): StaticAssetsSource {
  const range: string = (peerDependencies as Record<string, string>)[ASSETS_PACKAGE] ?? ''
  const name = range.startsWith('npm:')
    ? range.slice('npm:'.length, range.lastIndexOf('@'))
    : ASSETS_PACKAGE
  return {
    package: name,
    version,
    resolveFrom: import.meta.url,
  }
}

export async function enableModule(options: ModuleOptions, nuxt: Nuxt) {
  const mode = resolveSetupMode(nuxt)

  if (mode === 'unsupported-builder') {
    logger.warn('Nuxt DevTools only supports Vite mode, module is disabled.')
    return
  }

  if (mode === 'analyze-build') {
    await import('./integrations/analyze-build').then(({ setup }) => setup(nuxt, options))
    return
  }

  if (mode !== 'dev')
    return

  await nuxt.callHook('devtools:before')

  // Vite DevTools options Nuxt DevTools provides. They only fill in what the
  // user left unset in `vite.devtools`, and are applied in one place below so
  // both the Vite 8.3+ integration and the manual `DevTools()` plugin see them.
  const viteDevToolsDefaults: DevToolsConfig = {}

  // `disableAuthorization` disables the Vite DevTools client-auth prompt. The
  // resolved value is used (default `isSandboxed`), so sandboxes keep
  // auto-bypassing the prompt.
  if (options.disableAuthorization)
    viteDevToolsDefaults.clientAuth = false

  // `mcp` controls the aggregate MCP endpoint (`<base>__mcp`) Vite DevTools
  // mounts over every devframe's agent tools. Left `undefined` it follows
  // Vite DevTools' own default (`'auto'`).
  if (options.mcp !== undefined)
    viteDevToolsDefaults.mcp = options.mcp

  // Route the client-auth banner through Nuxt's terminal host where this Nuxt
  // has one (`useTerminal`, @nuxt/kit >= 4.6): the Nuxt CLI 4 TUI shows a
  // dismissible notice, plain terminals get its boxed-log fallback. A static
  // named import would throw on older kit, hence the dynamic feature check —
  // there, Vite DevTools' default stdout banner keeps printing.
  const kit = await import('@nuxt/kit')
  if ('useTerminal' in kit) {
    const { banner, onTrusted } = createTerminalAuthBanner(kit.useTerminal)
    viteDevToolsDefaults.banner = banner
    viteDevToolsDefaults.onTrusted = onTrusted
  }

  // Make unimport exposing more information, like the usage of each auto imported function
  nuxt.options.imports.collectMeta = true

  addPlugin({
    src: join(runtimeDir, 'plugins/devtools.client'),
    mode: 'client',
  })

  addPlugin({
    src: join(runtimeDir, 'plugins/devtools.server'),
    mode: 'server',
  })

  // See #980
  if (nuxt.options.dev) {
    nuxt.options.vite.optimizeDeps ||= {}
    nuxt.options.vite.optimizeDeps.include ||= []
    // Resolve from this module's own location so the entries work whether
    // `@nuxt/devtools` is a direct dependency or nested under `nuxt`.
    nuxt.options.vite.optimizeDeps.include.push(
      ...await Promise.all(OPTIMIZE_DEPS.map(async (id) => {
        try {
          return await resolvePath(id, {
            url: import.meta.url,
            conditions: [
              'module',
              'browser',
              'development',
              'import',
              'default',
            ],
          })
        }
        catch (error) {
          logger.warn(`[nuxt-devtools] Failed to resolve optimizeDeps entry \`${id}\``, error)
          return id
        }
      })),
    )
  }

  const ROUTE_PATH = `${nuxt.options.app.baseURL || '/'}/__nuxt_devtools__`.replace(MULTIPLE_SLASHES_RE, '/')
  const ROUTE_CLIENT = `${ROUTE_PATH}/client`
  const ROUTE_ANALYZE = `${ROUTE_PATH}/analyze`

  // In the dogfooding `nuxi dev client` flow the app under development *is*
  // the client — already served live on its own base — so don't mount the
  // built assets (whose stale copy would otherwise be what the dock opens).
  // The client app only exists in this repo, never next to the published
  // package, so the check can't misfire for users.
  const isSelfClient = resolve(nuxt.options.rootDir) === resolve(packageDir, 'client')
  const clientAssetsSource = isSelfClient
    ? undefined
    : resolveClientAssetsSource()
  // Where the client UI lives from the browser's point of view.
  const clientUrl = clientAssetsSource
    ? `${ROUTE_CLIENT}/`
    : `${nuxt.options.app.baseURL || '/'}/`.replace(MULTIPLE_SLASHES_RE, '/')

  // Nuxt serves the app through its own public listener while Vite runs on an
  // internal port behind it. Keep the public origin from Nuxt's listener so
  // Devframe's auth URL does not expose Vite's internal port.
  // Also allow every origin Nuxt listens on (e.g. LAN IPs with `--host`), so
  // Vite DevTools does not reject them as non-loopback.
  let publicDevServerOrigin: string | undefined
  const allowedOrigins: string[] = []
  nuxt.hook('listen', async (_server, listener) => {
    if (listener?.url)
      publicDevServerOrigin = new URL(listener.url).origin
    const urls: { url: string }[] = await listener?.getURLs?.() ?? []
    allowedOrigins.push(...urls.map(({ url }) => new URL(url).origin))
  })

  const branding: DevToolsConfig['branding'] = {
    productName: 'Nuxt DevTools',
    tagline: 'DevTools for Nuxt',
    primaryColor: '#099e61',
    logo: NUXT_LOGO,
    wordmark: NUXT_DEVTOOLS_WORDMARK,
    favicon: NUXT_LOGO,
    windowTitle: 'Nuxt DevTools',
  }

  viteDevToolsDefaults.branding = branding
  viteDevToolsDefaults.allowedOrigins = allowedOrigins

  // Vite 8.3+ registers the Vite DevTools integration itself from the
  // top-level `devtools` config option (vitejs/vite#23333), which keeps the
  // toggle in user hands (`vite: { devtools: false }` in `nuxt.config`).
  // Older Vite has no serve-mode integration, so fall back to installing the
  // `DevTools()` plugin manually. That plugin resolves its config from its own
  // options and overwrites `config.devtools`, so the defaults must be passed
  // to it directly.
  if (isGreaterThanOrEqual(viteVersion, '8.3.0')) {
    extendViteDevToolsConfig((devtools) => {
      // Merged rather than defaulted, so user origins don't drop the listener's.
      devtools.allowedOrigins = [
        ...devtools.allowedOrigins ?? [],
        ...allowedOrigins,
      ]
      for (const [key, value] of Object.entries(viteDevToolsDefaults))
        (devtools as Record<string, unknown>)[key] ??= value
    })
  }
  else {
    const DevTools = await import('@vitejs/devtools').then(r => r.DevTools(viteDevToolsDefaults))
    addVitePlugin(DevTools)
  }

  // Let Vite DevTools bind its RPC WebSocket to Nuxt's HTTPS listener rather
  // than a plain-HTTP side-car port, which HTTPS pages can't reach (#1152).
  addVitePlugin(createDevListenerPlugin(nuxt), { server: false })

  // Deferred: will be set when Vite DevTools plugin setup runs
  let connectDevToolsKit: ((ctx: any) => void | Promise<void>) | undefined

  // Do NOT pass `{ server: false }` here: under Nuxt 5 / Vite 8 the kit wraps
  // the plugin in an `applyToEnvironment` shell that strips the `devtools`
  // property, so `@vitejs/devtools` silently drops the dock entry. The
  // original client-vs-server RPC race is already handled by the guard inside
  // `connectDevToolsKit` (`if (devtoolsKitCtx) return`).
  let clientDevToolsCtx: ViteDevToolsNodeContext | undefined

  addVitePlugin(defineViteDevToolsPlugin({
    name: 'nuxt:devtools',
    configureServer: {
      order: 'post',
      handler(server) {
        if (server.config.build?.ssr)
          return
        return () => {
          if (clientDevToolsCtx)
            applyClientModuleResolution(clientDevToolsCtx, nuxt, server.config)
        }
      },
    },
    devtools: {
      async setup(ctx) {
        // Only the browser-serving client Vite context registers the `Nuxt`
        // group and its hub member — Nuxt's SSR Vite instance runs this same
        // setup callback too, and would otherwise create a second, inert
        // group + hub member. See `skipInSSR`.
        if (!skipInSSR(ctx)) {
          clientDevToolsCtx = ctx
          applyClientModuleResolution(ctx, nuxt)
          // `@vitejs/devtools` calls `initHub({ clientModuleResolution: '/@id/{specifier}' })`
          // after `devtools.setup(ctx)`, overwriting `ctx.staticConfig.dock.clientModuleResolution`
          // right before `provideConnectionMeta` runs. Re-apply Nuxt's effective Vite base there
          // (and in the `configureServer` post hook) so `/__devtools/__connection.json` and
          // `/__devtools/__client-imports.js` advertise `<viteBase>@id/{specifier}`.
          const host = ctx.host as typeof ctx.host & { provideConnectionMeta?: (getter: () => unknown) => void }
          if (host.provideConnectionMeta) {
            const provideConnectionMeta = host.provideConnectionMeta.bind(host)
            host.provideConnectionMeta = (getter) => {
              applyClientModuleResolution(ctx, nuxt)
              return provideConnectionMeta(getter)
            }
          }

          const resolveViteOrigin = ctx.host.resolveOrigin.bind(ctx.host)
          ctx.host.resolveOrigin = () => publicDevServerOrigin || resolveViteOrigin()

          if (clientAssetsSource) {
            // The client SPA ships relative asset URLs (mount-path portable),
            // which only resolve on the directory URL — send `…/client` to
            // `…/client/` before the static mount sees it.
            ctx.viteServer?.middlewares.use((req, res, next) => {
              const [pathname = '', search = ''] = (req.url ?? '').split('?')
              if (pathname !== ROUTE_CLIENT)
                return next()
              res.statusCode = 302
              res.setHeader('Location', `${ROUTE_CLIENT}/${search
                ? `?${search}`
                : ''}`)
              res.end()
            })
            // Serve `__connection.json` on the client's base (registered
            // before the static mount so its SPA fallback doesn't swallow the
            // route) — the same mounting the hub does for each devframe it
            // installs. Inside the hub's iframe the injected parent connection
            // wins; this makes a *direct* navigation to the client discover
            // the RPC endpoint too.
            if (ctx.host.mountConnectionMeta)
              await ctx.host.mountConnectionMeta(`${ROUTE_CLIENT}/`)
            // devframe's own static hosting: a local directory is served
            // directly; the default remote source resolves per request from a
            // locally installed `@nuxt/devtools-assets`, the on-disk cache, or
            // its CDN back-proxy (https://devfra.me/guide/client-assets.html).
            ctx.views.hostStatic(ROUTE_CLIENT, clientAssetsSource)
          }

          // Register the `Nuxt` group and a single **shared-frame anchor**
          // iframe. The anchor owns one kept-alive iframe (its `frameId`); the
          // client app ships a `devframe:frame-nav` postMessage shim that
          // announces one member dock per DevTools tab and soft-navigates
          // between them within that one iframe — no per-tab reload, and no
          // Node-side tab list. Requires `@vitejs/devtools` >= 0.4.5 /
          // `@devframes/hub` >= 0.7.11 (devframe#128 / vitejs/devtools#464).
          ctx.docks.register({
            id: NUXT_DEVTOOLS_GROUP_ID,
            type: 'group',
            title: 'Nuxt',
            icon: `${clientUrl}nuxt.svg`,
            category: 'framework',
            defaultOrder: -2000,
            defaultChildId: 'nuxt:devtools',
            categoryOrder: {
              pinned: 0,
              app: 1,
              analyze: 2,
              server: 3,
              modules: 4,
              documentation: 5,
              advanced: 6,
            },
          })

          ctx.docks.register({
            id: 'nuxt:devtools',
            type: 'iframe',
            title: 'Nuxt DevTools',
            icon: `${clientUrl}nuxt.svg`,
            url: clientUrl,
            groupId: NUXT_DEVTOOLS_GROUP_ID,
            frameId: 'nuxt:devtools',
            subTabs: { protocol: 'postmessage' },
            visibility: 'false',
            defaultOrder: -300,
          })
        }

        // Connect Nuxt DevTools to Vite DevTools Kit context
        await connectDevToolsKit?.(ctx)
      },
    },
  }))
  addPlugin({
    src: join(runtimeDir, 'plugins/vite-devtools.client'),
    mode: 'client',
  })

  // Mainly for the injected runtime plugin to access the settings
  // Usage `import settings from '#build/devtools/settings'`
  addTemplate({
    filename: 'devtools/settings.mjs',
    async getContents() {
      const uiOptions = await readLocalOptions<NuxtDevToolsOptions['ui']>(
        createDefaultTabOptions().ui,
        { root: nuxt.options.rootDir },
      )
      return `export default ${JSON.stringify({
        ui: uiOptions,
      })}`
    },
  })

  nuxt.hook('nitro:config', (config: AnyNitroConfig) => {
    // Check user opted-in for tasks
    if (config.experimental?.tasks)
      setServerTasksEnabledByDefault(true)

    // Inject inline script. Force our small runtime plugin to be bundled
    // rather than externalized as a node_modules import at runtime. Nitro v2
    // (`nitropack`, Nuxt 4) spells this `externals.inline` and its
    // `noExternals` is a boolean, so it must never receive an array: a
    // non-empty one is truthy and inlines every dependency. Nitro v3 (`nitro`,
    // Nuxt 5) has no `externals` and takes a `noExternals` list instead.
    const inlinePath = join(runtimeDir, 'nitro')
    if ('externals' in config) {
      config.externals ||= {}
      config.externals.inline ||= []
      config.externals.inline.push(inlinePath)
    }
    else if (Array.isArray(config.noExternals)) {
      config.noExternals.push(inlinePath)
    }
    else if (config.noExternals === undefined) {
      config.noExternals = [inlinePath]
    }
    config.virtual = config.virtual || {}
    config.virtual['#nuxt-devtools-inline'] = `export const script = \`
if (!window.__NUXT_DEVTOOLS_TIME_METRIC__) {
  Object.defineProperty(window, '__NUXT_DEVTOOLS_TIME_METRIC__', {
    value: {},
    enumerable: false,
    configurable: true,
  })
}
window.__NUXT_DEVTOOLS_TIME_METRIC__.appInit = Date.now()
\``
    config.plugins = config.plugins || []
    config.plugins.unshift(join(runtimeDir, 'nitro/inline'))
  })

  // Destructure `ctx` as a nested property rather than spreading it
  // (`...ctx`): `ctx.devtoolsKit` is a live getter, and spreading it into a
  // new object would freeze it to its pre-connect (`undefined`) value for
  // every integration below (see the comment in `server-rpc/index.ts`).
  const {
    connectDevToolsKit: _connectDevToolsKit,
    ctx,
  } = setupRPC(nuxt, options)

  connectDevToolsKit = _connectDevToolsKit

  extendViteConfig((config) => {
    config.server ||= {}
    config.server.fs ||= {}
    config.server.fs.allow ||= [
      searchForWorkspaceRoot(process.cwd()),
    ]
    config.server.fs.allow.push(packageDir)

    config.server.watch ||= {}
    config.server.watch.ignored ||= []
    if (!Array.isArray(config.server.watch.ignored))
      config.server.watch.ignored = [config.server.watch.ignored]
    config.server.watch.ignored.push('**/.nuxt/analyze/**')
    config.server.watch.ignored.push('**/.cache/nuxt-devtools/**')
  })

  addImports({
    name: 'useNuxtDevTools',
    from: join(runtimeDir, 'use-nuxt-devtools'),
  })

  // TODO: Use WS from nitro server when possible
  nuxt.hook('vite:serverCreated', (server) => {
    const devtoolsAnalyzeDir = join(nuxt.options.rootDir, 'node_modules/.cache/nuxt-devtools/analyze')

    server.middlewares.use(ROUTE_ANALYZE, serveStaticNodeMiddleware(devtoolsAnalyzeDir, { single: false }))
  })

  await import('./integrations/plugin-metrics').then(({ setup }) => setup(ctx))

  if (options.dataInspector !== false)
    await import('./integrations/data-inspector').then(({ setup }) => setup(ctx))

  await import('./integrations/assets').then(({ setup }) => setup(ctx))
  await import('./integrations/og').then(({ setup }) => setup(ctx))

  if (options.viteInspect !== false)
    await import('./integrations/vite-inspect').then(({ setup }) => setup(ctx))

  if (options.componentInspector !== false)
    await import('./integrations/vue-tracer').then(({ setup }) => setup(ctx))

  if (options.vueDevTools !== false)
    await import('./integrations/vue-devtools').then(({ setup }) => setup(ctx))

  if (options.codeServer?.enabled === false && options.vscode !== undefined) {
    deprecate(nuxt, 'NDT_DEP_0008', {
      api: 'devtools.vscode',
      replacement: 'devtools.codeServer',
    })
  }

  const integrations = [
    options.codeServer?.enabled !== false
      ? import('./integrations/code-server').then(({ setup }) => setup(ctx))
      : null,
    (options.experimental?.timeline || options.timeline?.enabled)
      ? import('./integrations/timeline').then(({ setup }) => setup(ctx))
      : null,
  ]

  await Promise.all(integrations)

  nuxt.hook('modules:done', () => nuxt.callHook('devtools:initialized', {
    version,
    packagePath: packageDir,
  }))

  const isMac = os.platform() === 'darwin'

  logger.log([
    colors.yellow(`  ➜ DevTools: `),
    colors.dim('press '),
    colors.green('Shift'),
    colors.dim(' + '),
    colors.green(isMac ? 'Option' : 'Alt'),
    colors.dim(' + '),
    colors.green('D'),
    colors.dim(` in the browser (v${version})`),
    '\n',
  ].join(''))
}

function defineViteDevToolsPlugin(plugin: PluginWithDevTools): Plugin<any> {
  return plugin as any
}

/**
 * Extend the `devtools` option of the Vite config — the Vite DevTools
 * integration config, read by Vite core since 8.3 (vitejs/vite#23333).
 * Respects a user opt-out (`devtools: false`) and normalizes `true`/missing
 * to an object.
 */
function extendViteDevToolsConfig(extend: (devtools: DevToolsConfig) => void) {
  extendViteConfig((config) => {
    if (config.devtools === false)
      return
    const devtools: DevToolsConfig = typeof config.devtools === 'object'
      ? config.devtools
      : {}
    extend(devtools)
    // Vite bundles its `devtools` option type from an older `@vitejs/devtools`
    // than the one installed here; the installed version is what reads it.
    config.devtools = devtools as typeof config.devtools
  })
}
