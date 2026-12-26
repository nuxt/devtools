import { createHooks } from 'hookable'
import { describe, expect, it, vi } from 'vitest'
import { resolveWelcomeTelemetry } from '../client/composables/telemetry-options'
import { setupTelemetryRPC } from '../src/server-rpc/telemetry'

function createNuxtStub(telemetry?: boolean | { enabled?: boolean }) {
  const hooks = createHooks()
  return {
    hooks,
    hook: hooks.hook.bind(hooks),
    callHook: hooks.callHook.bind(hooks),
    options: { telemetry },
  } as any
}

function createTelemetryStub() {
  return {
    eventFactories: {} as Record<string, any>,
    createEvent: vi.fn(),
    sendEvents: vi.fn(),
  }
}

describe('setupTelemetryRPC', () => {
  it('reports disabled when @nuxt/telemetry does not emit telemetry:setup', () => {
    const rpc = setupTelemetryRPC({
      nuxt: createNuxtStub(),
      options: {},
      refresh: vi.fn(),
    } as any)

    expect(rpc.getServerTelemetryEnabled()).toBe(false)
  })

  it('reports disabled when devtools.telemetry is false even if telemetry:setup fires', async () => {
    const nuxt = createNuxtStub(true)
    const rpc = setupTelemetryRPC({
      nuxt,
      options: { telemetry: false },
      refresh: vi.fn(),
    } as any)

    await nuxt.callHook('telemetry:setup', createTelemetryStub())

    expect(rpc.getServerTelemetryEnabled()).toBe(false)
  })

  it('reports disabled when nuxt.options.telemetry is false', async () => {
    const nuxt = createNuxtStub(false)
    const rpc = setupTelemetryRPC({
      nuxt,
      options: {},
      refresh: vi.fn(),
    } as any)

    await nuxt.callHook('telemetry:setup', createTelemetryStub())

    expect(rpc.getServerTelemetryEnabled()).toBe(false)
  })

  it('reports disabled when nuxt.options.telemetry.enabled is false', async () => {
    const nuxt = createNuxtStub({ enabled: false })
    const rpc = setupTelemetryRPC({
      nuxt,
      options: {},
      refresh: vi.fn(),
    } as any)

    await nuxt.callHook('telemetry:setup', createTelemetryStub())

    expect(rpc.getServerTelemetryEnabled()).toBe(false)
  })

  it('reports enabled and refreshes clients when telemetry:setup fires', async () => {
    const nuxt = createNuxtStub()
    const refresh = vi.fn()
    const telemetryStub = createTelemetryStub()
    const rpc = setupTelemetryRPC({
      nuxt,
      options: {},
      refresh,
    } as any)

    await nuxt.callHook('telemetry:setup', telemetryStub)

    expect(rpc.getServerTelemetryEnabled()).toBe(true)
    expect(refresh).toHaveBeenCalledWith('getServerTelemetryEnabled')
    expect(telemetryStub.createEvent).toHaveBeenCalledWith('devtools', { event: 'enabled' })

    rpc.telemetryEvent({ event: 'tab-click' }, true)
    expect(telemetryStub.createEvent).toHaveBeenCalledWith('devtools', { event: 'tab-click' })
    expect(telemetryStub.sendEvents).toHaveBeenCalledTimes(1)
  })
})

describe('resolveWelcomeTelemetry', () => {
  it('keeps the checkbox unchecked when global telemetry is disabled', () => {
    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: false,
      localTelemetryEnabled: null,
    })).toBe(false)

    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: false,
      localTelemetryEnabled: true,
      hasUserToggled: true,
      currentValue: true,
    })).toBe(false)
  })

  it('stays unchecked while server telemetry status is pending', () => {
    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: null,
      localTelemetryEnabled: null,
    })).toBe(false)
  })

  it('checks by default on first visit when server telemetry is enabled', () => {
    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: true,
      localTelemetryEnabled: null,
    })).toBe(true)
  })

  it('preserves saved local opt-out when server telemetry is enabled', () => {
    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: true,
      localTelemetryEnabled: false,
    })).toBe(false)
  })

  it('preserves an explicit toggle made on the welcome screen', () => {
    expect(resolveWelcomeTelemetry({
      serverTelemetryEnabled: true,
      localTelemetryEnabled: null,
      hasUserToggled: true,
      currentValue: false,
    })).toBe(false)
  })
})
