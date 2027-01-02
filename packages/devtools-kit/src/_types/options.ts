import type { Import } from 'unimport'
import type { ModuleCustomTab } from './custom-tabs'
import type { ServerRouteInfo, ServerRouteInput, ServerTaskInfo } from './integrations'

/** @deprecated Part of the removed `vscode` integration. */
export type CodeServerType = 'ms-code-cli' | 'ms-code-server' | 'coder-code-server'

export interface ModuleOptions {
  /**
   * Enable DevTools
   *
   * @default true
   */
  enabled: boolean

  /**
   * Custom tabs
   *
   * This is in static format, for dynamic injection, call `nuxt.hook('devtools:customTabs')` instead
   */
  customTabs?: ModuleCustomTab[]

  /** Code Server integration options. */
  codeServer?: CodeServerIntegrationOptions

  /**
   * Legacy VS Code Server integration options.
   *
   * @deprecated Use `codeServer`. Legacy modes are no longer supported.
   */
  vscode?: VSCodeIntegrationOptions

  /**
   * Enable Vue Component Inspector
   *
   * @default true
   */
  componentInspector?: boolean

  /**
   * Enable the Vue DevTools integration, which registers Vue DevTools'
   * own dock entry next to the Nuxt one.
   *
   * @default true
   */
  vueDevTools?: boolean

  /**
   * Enable the Vite Inspect integration.
   *
   * `vite-plugin-inspect` is an optional peer dependency. When it isn't
   * installed, DevTools shows an install launcher in its place (like Vite Plus
   * DevTools); once installed, the real Inspect view is mounted. Set this to
   * `false` to disable the integration (and its launcher) entirely.
   *
   * @default true
   */
  viteInspect?: boolean

  /**
   * Enable the Data Inspector integration, which registers the live
   * `Nuxt Application` data source and mounts the Data Inspector panel.
   *
   * @default true
   */
  dataInspector?: boolean

  /**
   * Disable the DevTools client authorization prompt, allowing any browser to
   * connect without approving it first.
   *
   * Note: disabling authorization lets any browser (including other devices, if
   * you expose the dev server to your LAN/WAN) connect to DevTools and access
   * your server and filesystem. Only disable it in trusted environments.
   *
   * @default false
   */
  disableAuthorization?: boolean

  /**
   * Expose the Vite DevTools MCP endpoint (`/__devtools/__mcp`), which
   * lets AI agents call the DevTools' agent tools over the Model Context
   * Protocol.
   *
   * Disabled by default (`false`) because the unauthenticated endpoint relies
   * on loopback checks that local tunnels (such as `nuxt dev --tunnel`,
   * `cloudflared`, or `ngrok`) and reverse proxies can bypass.
   *
   * - `false`: never mount it (default).
   * - `'auto'`: mount the endpoint once any DevTools integration exposes an
   *   agent tool.
   * - `true`: always mount it.
   * - `DevToolsMcpOptions`: always mount it with custom options such as
   *   `authorization` (recommended whenever the dev server is reachable over a
   *   tunnel or proxy).
   *
   * Same as setting `vite.devtools.mcp`, which takes precedence.
   *
   * @default false
   */
  mcp?: boolean | 'auto' | DevToolsMcpOptions

  /**
   * Experimental features
   */
  experimental?: {
    /**
     * Timeline tab
     * @deprecated Use `timeline.enable` instead
     */
    timeline?: boolean
  }

  /**
   * Options for the timeline tab
   */
  timeline?: {
    /**
     * Enable timeline tab
     *
     * @default false
     */
    enabled?: boolean
    /**
     * Track on function calls
     */
    functions?: {
      include?: (string | RegExp | ((item: Import) => boolean))[]
      /**
       * Include from specific modules
       *
       * @default ['#app', '@unhead/vue']
       */
      includeFrom?: string[]
      exclude?: (string | RegExp | ((item: Import) => boolean))[]
    }
  }

  /**
   * Options for assets tab
   */
  assets?: {
    /**
     * Allowed file extensions for assets tab to upload.
     * To security concern.
     *
     * Set to '*' to disbale this limitation entirely
     *
     * @default Common media and txt files
     */
    uploadExtensions?: '*' | string[]
  }

  /**
   * Enable anonymous telemetry, helping us improve Nuxt DevTools.
   *
   * By default it will respect global Nuxt telemetry settings.
   */
  telemetry?: boolean
}

export interface DevToolsMcpOptions {
  /**
   * Route segment the MCP endpoint binds to, relative to the DevTools base.
   *
   * @default '__mcp'
   */
  path?: string

  /**
   * Optional identity check layered on top of the origin gate (a Bearer token
   * string, a custom predicate, or `false` for loopback-only checks).
   */
  authorization?: string | ((request: Request) => boolean | Promise<boolean>) | false

  /**
   * Extra `Origin` header values to accept beyond loopback, or `false` to
   * disable origin checking.
   */
  allowedOrigins?: readonly string[] | false
}

export interface CodeServerIntegrationOptions {
  /**
   * Enable the Code Server integration.
   *
   * @default true
   */
  enabled?: boolean

  /** Path or command name for Coder's `code-server` binary. */
  bin?: string

  /** Workspace opened by Code Server. Defaults to the Nuxt root directory. */
  cwd?: string

  /** Port for the Code Server process. Defaults to the plugin's free-port behavior. */
  serverPort?: number

  /** Host for the Code Server process. Defaults to the plugin's loopback host. */
  host?: string

  /** Additional safe arguments passed to `code-server`. */
  args?: string[]

  /** Additional safe environment variables passed to `code-server`. */
  env?: Record<string, string>

  /** Suffix used to isolate the authenticated Code Server session cookie. */
  cookieSuffix?: string

  /** Milliseconds to wait for Code Server to become ready. */
  startTimeout?: number
}

/** @deprecated Use {@link CodeServerIntegrationOptions}. */
export interface VSCodeIntegrationOptions {
  /**
   * Enable VS Code Server integration
   */
  enabled?: boolean

  /**
   * Start VS Code Server on boot
   *
   * @default false
   */
  startOnBoot?: boolean

  /**
   * Port to start VS Code Server
   *
   * @default 3080
   */
  port?: number

  /**
   * Reuse existing server if available (same port)
   */
  reuseExistingServer?: boolean

  /**
   * Determine whether to use code-server or vs code tunnel
   *
   * @default 'local-serve'
   */
  mode?: 'local-serve' | 'tunnel'
  /**
   * Options for VS Code tunnel
   */
  tunnel?: VSCodeTunnelOptions

  /**
   * Determines which binary and arguments to use for VS Code.
   *
   * By default, uses the MS Code Server (ms-code-server).
   * Can alternatively use the open source Coder code-server (coder-code-server),
   * or the MS VS Code CLI (ms-code-cli)
   *  @default 'ms-code-server'
   */
  codeServer?: CodeServerType

  /**
   * Host address to listen on. Unspecified by default.
   */
  host?: string
}

/** @deprecated Tunnels are not supported by the Code Server integration. */
export interface VSCodeTunnelOptions {
  /**
   * the machine name for port forwarding service
   *
   * default: device hostname
   */
  name?: string
}

export interface NuxtDevToolsOptions {
  behavior: {
    telemetry: boolean | null
    openInEditor: string | undefined
  }
  ui: {
    componentsGraphShowGlobalComponents: boolean
    componentsGraphShowLayouts: boolean
    componentsGraphShowNodeModules: boolean
    componentsGraphShowPages: boolean
    componentsGraphShowWorkspace: boolean
    componentsView: 'list' | 'graph'
    hiddenTabCategories: string[]
    hiddenTabs: string[]
    pinnedTabs: string[]
    scale: number
    showExperimentalFeatures: boolean
    showHelpButtons: boolean
  }
  serverRoutes: {
    selectedRoute: ServerRouteInfo | null
    view: 'tree' | 'list'
    inputDefaults: Record<string, ServerRouteInput[]>
    sendFrom: 'app' | 'devtools'
  }
  serverTasks: {
    enabled: boolean
    selectedTask: ServerTaskInfo | null
    view: 'tree' | 'list'
    inputDefaults: Record<string, ServerRouteInput[]>
  }
  assets: {
    view: 'grid' | 'list'
  }
}
