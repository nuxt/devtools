import type { NuxtHooks } from '@nuxt/schema'
import type { } from '@nuxt/telemetry'
import type { NuxtDevtoolsServerContext, ServerFunctions } from '../types'
import { version } from '../../package.json'
import { getOptions } from './options'

const SEND_DELAY = 5_000

type ArgumentsType<T> = T extends (...args: infer A) => any ? A : never

function throttle<T extends () => any>(fn: T, delay: number) {
  let timer: ReturnType<typeof setTimeout> | undefined

  return () => {
    if (!timer) {
      timer = setTimeout(() => {
        timer = undefined
        fn()
      }, delay)
    }
  }
}

let telemetry: ArgumentsType<NuxtHooks['telemetry:setup']>[0] | undefined

const throttledSend = throttle(() => {
  telemetry?.sendEvents()
}, SEND_DELAY)

export function setupTelemetryRPC({ nuxt, options, refresh }: NuxtDevtoolsServerContext) {
  telemetry = undefined

  const nuxtTelemetry = nuxt.options?.telemetry as boolean | { enabled?: boolean } | undefined
  if (
    options.telemetry !== false
    && nuxtTelemetry !== false
    && (typeof nuxtTelemetry !== 'object' || nuxtTelemetry?.enabled !== false)
  ) {
    // Only when global telemetry is enabled, the hook will be called
    nuxt.hook('telemetry:setup', (t) => {
      telemetry = t
      // console.log('Telemetry is enabled')
      t.eventFactories.devtools = (_, payload) => {
        return {
          name: 'devtools',
          version,
          ...payload,
        }
      }
      t.createEvent('devtools', { event: 'enabled' })
      refresh('getServerTelemetryEnabled')
    })
  }

  return {
    getServerTelemetryEnabled() {
      return Boolean(telemetry)
    },
    telemetryEvent(payload: object, immediate = false) {
      telemetryEvent(payload, immediate)
    },
  } satisfies Partial<ServerFunctions>
}

export function telemetryEvent(payload: object, immediate = false) {
  if (!telemetry)
    return

  if (getOptions()?.behavior.telemetry === false)
    return

  telemetry.createEvent('devtools', payload)

  if (immediate)
    telemetry.sendEvents()
  else
    throttledSend()
}
