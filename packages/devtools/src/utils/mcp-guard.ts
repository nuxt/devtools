import type { DevToolsConfig } from '@vitejs/devtools/config'
import type { IncomingHttpHeaders } from 'node:http'
import type { Plugin } from 'vite'
import { posix } from 'node:path'
import { DEVTOOLS_MOUNT_PATH } from '@vitejs/devtools-kit/constants'
import { isLoopbackAddress, isLoopbackHostname } from 'devframe/utils/origin'

const LEADING_SLASHES_RE = /^\/+/
const TRAILING_SLASHES_RE = /\/+$/
const INVALID_HOST_CHARS_RE = /[\s/?#@\\]/
const FORWARDED_FOR_PARAM_RE = /^for=(.+)$/i
const IPV4_WITH_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/
const BRACKETED_IPV6_WITH_PORT_RE = /^\[([^\]]+)\](?::\d+)?$/

const SINGLE_OR_LIST_IP_HEADERS = [
  'x-forwarded-for',
  'cf-connecting-ip',
  'true-client-ip',
  'x-real-ip',
  'x-client-ip',
] as const

function resolveMcpPath(mcp: DevToolsConfig['mcp']): string | null {
  if (mcp === false)
    return null
  if (typeof mcp === 'object' && mcp !== null && typeof mcp.path === 'string') {
    const trimmed = mcp.path.trim().replace(LEADING_SLASHES_RE, '')
    if (trimmed)
      return trimmed
  }
  return '__mcp'
}

function hasMcpAuthorization(mcp: DevToolsConfig['mcp']): boolean {
  return typeof mcp === 'object' && mcp !== null && Boolean(mcp.authorization)
}

function hasExplicitMcpAllowedOrigins(mcp: DevToolsConfig['mcp']): boolean {
  return typeof mcp === 'object' && mcp !== null && mcp.allowedOrigins !== undefined
}

function decodePathname(rawPathname: string): string {
  try {
    return decodeURIComponent(rawPathname)
  }
  catch {
    return rawPathname
  }
}

export function isMcpRequestPath(url: string | undefined, base: string, mcpSegment: string): boolean {
  if (!url)
    return false

  const rawPathname = url.split('?', 1)[0] || ''
  const normalizedPathname = posix.normalize(decodePathname(rawPathname))
  const segment = mcpSegment.replace(LEADING_SLASHES_RE, '').replace(TRAILING_SLASHES_RE, '')
  if (!segment)
    return false

  const directTarget = `${DEVTOOLS_MOUNT_PATH}${segment}`
  if (normalizedPathname === directTarget || normalizedPathname.startsWith(`${directTarget}/`))
    return true

  const prefix = base.replace(TRAILING_SLASHES_RE, '')
  if (prefix) {
    const prefixedTarget = `${prefix}${directTarget}`
    if (normalizedPathname === prefixedTarget || normalizedPathname.startsWith(`${prefixedTarget}/`))
      return true
  }

  return false
}

export function extractHostHostname(hostHeader: string): string | null {
  const trimmed = hostHeader.trim()
  if (!trimmed || INVALID_HOST_CHARS_RE.test(trimmed))
    return null

  try {
    const parsed = new URL(`http://${trimmed}`)
    return parsed.hostname || null
  }
  catch {
    return null
  }
}

function normalizeHeaderValues(value: string | string[] | undefined): string[] {
  if (value === undefined)
    return []
  return Array.isArray(value)
    ? value
    : [value]
}

function stripIpPort(raw: string): string {
  const trimmed = raw.trim()
  const bracketed = BRACKETED_IPV6_WITH_PORT_RE.exec(trimmed)
  if (bracketed)
    return bracketed[1]!
  const ipv4Port = IPV4_WITH_PORT_RE.exec(trimmed)
  if (ipv4Port)
    return ipv4Port[1]!
  return trimmed
}

function isLoopbackForwardedIp(raw: string): boolean {
  const ip = stripIpPort(raw)
  return Boolean(ip) && isLoopbackAddress(ip)
}

function hasNonLoopbackForwardedFor(headerValues: string[]): boolean {
  for (const headerValue of headerValues) {
    for (const element of headerValue.split(',')) {
      for (const param of element.split(';')) {
        const match = FORWARDED_FOR_PARAM_RE.exec(param.trim())
        if (!match)
          continue
        let raw = match[1]!.trim()
        if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2)
          raw = raw.slice(1, -1).trim()
        if (!isLoopbackForwardedIp(raw))
          return true
      }
    }
  }
  return false
}

/**
 * Detect requests to an unauthenticated MCP route that arrived via a remote
 * tunnel or reverse proxy (e.g. `nuxt dev --tunnel` / `cloudflared` / `ngrok`),
 * where the TCP peer is loopback even though the caller is remote.
 */
export function isProxiedRemoteMcpRequest(headers: IncomingHttpHeaders): boolean {
  const hostValues = normalizeHeaderValues(headers.host)
  for (const hostValue of hostValues) {
    const hostname = extractHostHostname(hostValue)
    if (!hostname || !isLoopbackHostname(hostname))
      return true
  }

  for (const forwardedHostValue of normalizeHeaderValues(headers['x-forwarded-host'])) {
    for (const entry of forwardedHostValue.split(',')) {
      const hostname = extractHostHostname(entry)
      if (!hostname || !isLoopbackHostname(hostname))
        return true
    }
  }

  for (const headerName of SINGLE_OR_LIST_IP_HEADERS) {
    for (const headerValue of normalizeHeaderValues(headers[headerName])) {
      for (const entry of headerValue.split(',')) {
        if (!isLoopbackForwardedIp(entry))
          return true
      }
    }
  }

  const forwardedValues = normalizeHeaderValues(headers.forwarded)
  if (forwardedValues.length > 0 && hasNonLoopbackForwardedFor(forwardedValues))
    return true

  return false
}

/**
 * Defense-in-depth middleware for when a user explicitly enables Vite DevTools'
 * MCP endpoint (`devtools.mcp: true | 'auto'`) without configuring
 * `authorization`. Rejects requests carrying non-loopback `Host` or proxy
 * forwarding headers so tunnels like `nuxt dev --tunnel` cannot expose
 * unauthenticated MCP tools to remote visitors.
 */
export function createMcpGuardPlugin(defaultMcp: DevToolsConfig['mcp']): Plugin {
  return {
    name: 'nuxt:devtools:mcp-guard',
    enforce: 'pre',
    apply: 'serve',
    configureServer: {
      order: 'pre',
      handler(server) {
        if (server.config.build?.ssr)
          return

        const devtoolsConfig = (server.config as { devtools?: DevToolsConfig | boolean }).devtools
        const effectiveMcp = devtoolsConfig === false
          ? false
          : (typeof devtoolsConfig === 'object' && devtoolsConfig?.mcp !== undefined
              ? devtoolsConfig.mcp
              : defaultMcp)

        const mcpSegment = resolveMcpPath(effectiveMcp)
        if (!mcpSegment || hasMcpAuthorization(effectiveMcp) || hasExplicitMcpAllowedOrigins(effectiveMcp))
          return

        const base = server.config.base || '/'
        server.middlewares.use((req, res, next) => {
          if (isMcpRequestPath(req.url, base, mcpSegment) && isProxiedRemoteMcpRequest(req.headers)) {
            res.statusCode = 403
            res.setHeader('Content-Type', 'text/plain; charset=utf-8')
            res.end('Forbidden: unauthenticated MCP access is only allowed directly from loopback. Configure `devtools.mcp.authorization` to allow proxied or tunneled access.')
            return
          }
          next()
        })
      },
    },
  }
}
